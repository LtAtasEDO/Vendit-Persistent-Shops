/***** Vendit Persistent Shops Module (v1.3.4; converted from macro v3.0.3)
 * UI: Player "Buy" button narrower (no flex-grow)
 * UI: Edit dialog uses a single scrollbar (window-content); list no longer scrolls separately
 * Fix: data-items attribute typo that broke item rows (and delete ✖ appearance)
 * UX: Manager list live-refresh on New / Save / Delete
 * Safe: extra-robust venditId sanitizing for tile args
 * Keeps: socket GM stock writes, Preview, Quick Add, Test Roll, theme, autosize, themed footer buttons
 * UI: Freezed per dialog instance to stop creep
*****/

const MODULE_ID = "vendit";
const MODULE_VERSION = "1.3.4";
const STORE_NS = MODULE_ID;
const STORE_KEY = "db";
const FLAG_VER  = 7;
const SOCKET = `module.${MODULE_ID}`;
const BINDER_MACRO_NAME = "Vendit Binder";
const LEGACY_BINDER_MACRO_NAME = "Vendit\u2122 Binder";
const BINDER_MACRO_IMG = "modules/vendit/assets/Vendit.svg";

let calendarHookBound = false;
let calendarProcessing = false;
let tileHookBound = false;
let gmPurchaseQueue = Promise.resolve();
const purchaseWaiters = new Map();

/* -------------------- tiny utils -------------------- */
const esc = (s="") => String(s)
  .replaceAll("&","&amp;").replaceAll("<","&lt;")
  .replaceAll(">","&gt;").replaceAll('"',"&quot;")
  .replaceAll("'","&#039;");
const makeId = (length = 16) =>
  foundry?.utils?.randomID?.(length)
  ?? `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`.slice(0, length);
const currentSceneId = () => canvas?.scene?.id ?? null;
const currentSceneName = () => canvas?.scene?.name ?? "";
const activeSceneDocument = () => game.scenes?.find?.(scene => scene.active) ?? null;
const activeSceneId = () => activeSceneDocument()?.id ?? null;
const activeSceneName = () => activeSceneDocument()?.name ?? "";
const isActiveGM = () => {
  if (!game.user?.isGM) return false;
  const activeGM = game.users?.activeGM;
  return !activeGM || activeGM.id === game.user.id;
};
const shopIsOnActiveScene = (shop) => {
  const sceneId = activeSceneId();
  return !!sceneId && !!shop?.sceneId && shop.sceneId === sceneId;
};

async function copyVenditText(text, label="Script"){
  try {
    if (navigator?.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return ui.notifications.info(`${label} copied to clipboard.`);
    }
  } catch {}
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    document.execCommand("copy");
    ta.remove();
    return ui.notifications.info(`${label} copied to clipboard.`);
  } catch {
    return ui.notifications.warn(`Could not copy automatically. Script: ${text}`);
  }
}

async function inspectVenditBoundTile(shop){
  const uuid = String(shop?.tileUuid || "").trim();
  if (!uuid) return { bound: false, exists: false, uuid: "", tileName: "None", sceneName: "" };
  try {
    const doc = await fromUuid(uuid);
    const tile = getTileDocument(doc);
    if (tile){
      const scene = tile.parent?.documentName === "Scene" ? tile.parent : game.scenes?.get?.(tile.parent?.id);
      return {
        bound: true,
        exists: true,
        uuid,
        tileName: tile.name || `Tile ${tile.id || ""}`,
        sceneName: scene?.name || shop.sceneName || "Unknown Scene"
      };
    }
  } catch {}
  return { bound: true, exists: false, uuid, tileName: "Deleted / Missing Tile", sceneName: shop.sceneName || "Unknown Scene" };
}


/* -------------------- storage -------------------- */
function defaultDynamicSettings(){
  return {
    enabled:false,
    stockSource:"table",
    stockTable:"",
    stockPack:"",
    stockPool:[],
    minItems:3,
    maxItems:6,
    qtyMin:1,
    qtyMax:4,
    cycleDaysMin:2,
    cycleDaysMax:3,
    npcTraffic:true,
    nextCycle:0,
    lastCycle:0,
    saleEnabled:false,
    saleSource:"table",
    saleTable:"",
    salePack:"",
    salePool:[]
  };
}
function defaultGlobalDynamic(){
  return {
    autoTiles:false,
    autoTileKeywords:"vendit,vending machine,vending",
    autoTileTemplateId:"",
    salePingsMin:1,
    salePingsMax:3
  };
}
function defaultRuntime(){
  return {
    saleDayKey:"",
    saleSchedule:[],
    lastTimestamp:0
  };
}
function defaultDB(){
  return {
    _ver: FLAG_VER,
    era2045:false,
    defaults:{
      packKey:"",
      rollTable:"",
      interactionRangeSquares:2,
      dynamic:defaultGlobalDynamic()
    },
    runtime:defaultRuntime(),
    vendits:{}
  };
}
function normalizePool(pool){
  return Array.isArray(pool) ? pool.filter(Boolean).map(entry => ({
    uuid:String(entry.uuid || ""),
    name:String(entry.name || "Unknown Item"),
    img:String(entry.img || "icons/svg/item-bag.svg")
  })) : [];
}
function normalizeDB(val){
  const db = (val && typeof val === "object") ? val : defaultDB();
  db.defaults ||= {};
  db.defaults.packKey ||= "";
  db.defaults.rollTable ||= "";
  if (!Number.isFinite(Number(db.defaults.interactionRangeSquares))) db.defaults.interactionRangeSquares = 2;
  db.defaults.interactionRangeSquares = Math.max(0, Math.min(12, Number(db.defaults.interactionRangeSquares)));
  db.defaults.dynamic = foundry.utils.mergeObject(defaultGlobalDynamic(), db.defaults.dynamic || {}, {inplace:false});
  db.runtime = foundry.utils.mergeObject(defaultRuntime(), db.runtime || {}, {inplace:false});
  db.vendits ||= {};

  for (const v of Object.values(db.vendits)){
    v.items = (v.items ?? []).map(it => {
      const price = Math.max(0, Number(it.price ?? 0));
      return {
        ...it,
        qty: typeof it.qty === "number" ? it.qty : 1,
        infinite:!!it.infinite,
        basePrice:Math.max(0, Number(it.basePrice ?? price)),
        regularPrice:Math.max(0, Number(it.regularPrice ?? price)),
        priceFactor:Number(it.priceFactor ?? 100),
        dynamicManaged:!!it.dynamicManaged,
        saleUntil:Number(it.saleUntil ?? 0),
        saleFactor:Number(it.saleFactor ?? 0)
      };
    });
    v.dynamic = foundry.utils.mergeObject(defaultDynamicSettings(), v.dynamic || {}, {inplace:false});
    v.dynamic.stockPack ||= "";
    v.dynamic.salePack ||= "";
    v.dynamic.stockPool = normalizePool(v.dynamic.stockPool);
    v.dynamic.salePool = normalizePool(v.dynamic.salePool);
    if (!v.dynamic.stockTable) v.dynamic.stockTable = v.rollTable || "";
    v.tileUuid ||= "";
  }
  db._ver = FLAG_VER;
  return db;
}
function registerSettings(){
  game.settings.register(STORE_NS, STORE_KEY, {
    name: "Vendit DB",
    scope: "world",
    config: false,
    type: Object,
    default: defaultDB()
  });
}
async function loadAll(){
  const val = await game.settings.get(STORE_NS, STORE_KEY);
  return normalizeDB(val);
}
async function saveAll(db){ return game.settings.set(STORE_NS, STORE_KEY, normalizeDB(db)); }

/* -------------------- GM socket writes stock for players -------------------- */
let socketBound = false;
function bindVenditSocket(){
  if (socketBound) return;
  game.socket.on(SOCKET, async msg => {
    if (!msg) return;

    if (msg.op === "purchase-response" && msg.userId === game.user.id){
      const waiter = purchaseWaiters.get(msg.nonce);
      if (waiter){ purchaseWaiters.delete(msg.nonce); waiter.resolve(msg.result); }
      return;
    }

    if (msg.op === "item-preview" && isActiveGM()){
      try {
        const preview = await resolveShopPreview(msg.payload);
        game.socket.emit(SOCKET, {op:"preview-result", nonce:msg.payload?.nonce, userId:msg.payload?.userId, preview});
      } catch (error) {
        game.socket.emit(SOCKET, {op:"preview-result", nonce:msg.payload?.nonce, userId:msg.payload?.userId, message:error.message || "Item preview unavailable."});
      }
      return;
    }

    if (msg.op === "purchase" && isActiveGM()){
      // Serialize requests on one authoritative GM so multiple GM clients cannot double-dispense.
      gmPurchaseQueue = gmPurchaseQueue.then(async () => {
        const result = await gmProcessPurchase(msg);
        game.socket.emit(SOCKET, {op:"purchase-response", nonce:msg.nonce, userId:msg.userId, result});
      }).catch(error => console.error("Vendit | GM purchase queue failed", error));
      return;
    }

    // Compatibility with 1.1.x clients; new 1.2.0 purchases use the authoritative purchase path above.
    if (msg.op === "stock" && isActiveGM()){
      const db = await loadAll();
      const v = db.vendits?.[msg.id];
      if (v && v.items?.[msg.index]){
        v.items[msg.index].qty = Math.max(0, Number(msg.qty|0));
        await saveAll(db);
      }
    }
  });
  socketBound = true;
}

/* -------------------- item/wealth helpers -------------------- */
async function adjustWealth(actor, delta, reason="Vendit Transaction"){
  const w = foundry.utils.deepClone(actor.system?.wealth ?? {});
  const before = w.value ?? 0;
  w.value = before + (delta|0);
  w.transactions ??= [];
  const dir = delta>=0 ? "Increased" : "Decreased";
  w.transactions.push([`${dir} by ${Math.abs(delta|0)} to ${w.value|0}`, reason]);
  await actor.update({"system.wealth": w});
}
async function giveItem(actor, itemDoc){
  const data = foundry.utils.deepClone(itemDoc.toObject());
  delete data._id;
  delete data.flags?.["cyberpunk-red-core"]?.cprInstallTree;
  delete data.flags?.cprInstallTree;
  return actor.createEmbeddedDocuments("Item", [data], {
    createInstalled: false,
    CPRsplitStack: true
  });
}
async function byUUID(uuid){ try{ return await fromUuid(uuid); }catch{ return null; } }

function purchaseNonce(){ return `${game.user?.id || "u"}-${Date.now()}-${makeId(8)}`; }
async function gmProcessPurchase(request){
  const fail = message => ({ok:false, message});
  try{
    const db = await loadAll();
    const shop = db.vendits?.[request.shopId];
    if (!shop) return fail("Vendit no longer exists.");

    let index = Number(request.index);
    let item = shop.items?.[index];
    if (!item || (request.itemUuid && String(item.uuid || "") !== String(request.itemUuid))){
      index = (shop.items || []).findIndex(entry => String(entry.uuid || "") === String(request.itemUuid || ""));
      item = index >= 0 ? shop.items[index] : null;
    }
    if (!item) return fail("Inventory changed. Re-open Vendit and try again.");
    if (!item.infinite && Number(item.qty || 0) <= 0) return fail(`${item.name} is sold out.`);

    const buyer = await byUUID(request.buyerUuid);
    if (!buyer || buyer.documentName !== "Actor") return fail("Buyer Actor could not be resolved.");
    const requester = game.users?.get(request.userId);
    const ownerLevel = globalThis.CONST?.DOCUMENT_OWNERSHIP_LEVELS?.OWNER ?? 3;
    if (requester && !requester.isGM && typeof buyer.testUserPermission === "function" && !buyer.testUserPermission(requester, ownerLevel)){
      return fail("You do not own the selected buyer Actor.");
    }

    const doc = await byUUID(item.uuid);
    if (!doc) return fail("Item no longer exists.");
    const cost = Math.max(0, Number(item.price || 0));
    const funds = Number(buyer.system?.wealth?.value ?? 0);
    if (cost > funds) return fail(`${buyer.name} can’t afford ${item.name} (${cost} eb).`);

    const existingIds = new Set(buyer.items.map(entry => entry.id));
    let created = [];
    let paid = false;
    try{
      if (cost > 0){ await adjustWealth(buyer, -cost, `Vendit: ${item.name}`); paid = true; }
      created = await giveItem(buyer, doc) || [];
      if (!item.infinite){
        item.qty = Math.max(0, Number(item.qty || 0) - 1);
        await saveAll(db);
      }
    }catch(error){
      try{
        const ids = (created || []).map(entry => entry?.id).filter(id => id && !existingIds.has(id));
        if (ids.length){
          await buyer.deleteEmbeddedDocuments("Item", ids, {
            unloadAmmo: false,
            deleteInstalled: true
          });
        }
      }catch(rollbackError){ console.error("Vendit | Item rollback failed", rollbackError); }
      if (paid){
        try{ await adjustWealth(buyer, +cost, `Vendit Refund: ${item.name}`); }
        catch(refundError){ console.error("Vendit | Wealth rollback failed", refundError); }
      }
      throw error;
    }

    try{
      await ChatMessage.create({content:`<b>Vendit</b>: Dispensed <i>${esc(item.name)}</i> to <b>${esc(buyer.name)}</b> (${cost} eb).`, speaker:ChatMessage.getSpeaker({alias:"Vendit"})});
    }catch(chatError){
      // A chat-render failure must never report a completed purchase as failed or charge twice on retry.
      console.warn("Vendit | Purchase completed but chat log could not be created", chatError);
    }
    return {ok:true, index, qty:Number(item.qty || 0), infinite:!!item.infinite, cost, itemName:item.name, price:Number(item.price || 0), saleUntil:Number(item.saleUntil || 0), saleFactor:Number(item.saleFactor || 0), priceFactor:Number(item.priceFactor || 100)};
  }catch(error){
    console.error("Vendit | Authoritative purchase failed", error);
    return fail("Purchase failed. Check the GM console.");
  }
}
async function requestVenditPurchase({shopId,index,itemUuid,buyerUuid}){
  const request = {shopId,index,itemUuid,buyerUuid,userId:game.user.id,nonce:purchaseNonce()};
  if (game.user.isGM) return gmProcessPurchase(request);
  return new Promise(resolve => {
    const timer = setTimeout(() => {
      if (!purchaseWaiters.has(request.nonce)) return;
      purchaseWaiters.delete(request.nonce);
      resolve({ok:false, message:"No GM response from Vendit. Try again when the GM is connected."});
    }, 6000);
    purchaseWaiters.set(request.nonce, {resolve:result => { clearTimeout(timer); resolve(result); }});
    game.socket.emit(SOCKET, {op:"purchase", ...request});
  });
}

/* -------------------- reference parsing -------------------- */
function splitReferenceList(value){
  if (Array.isArray(value)) return value.flatMap(splitReferenceList);
  return String(value ?? "")
    .split(/[\r\n,;]+/g)
    .map(ref => ref.trim().replace(/^['"]|['"]$/g, ""))
    .filter(Boolean);
}
function randomFrom(list){
  return Array.isArray(list) && list.length ? list[randomInt(0, list.length - 1)] : null;
}
function normalizePackKey(ref){
  let value = String(ref || "").trim();
  if (!value) return "";
  value = value.replace(/^Compendium\./i, "");
  const itemMarker = value.indexOf(".Item.");
  if (itemMarker >= 0) value = value.slice(0, itemMarker);
  return value;
}
function matchingPacks(key, documentName){
  if (!key) return [];
  const direct = game.packs.get(key);
  const low = key.toLowerCase();
  const matches = game.packs.filter(pack => {
    if (pack === direct || pack.documentName !== documentName) return false;
    const values = [
      pack.collection,
      pack.metadata?.id,
      pack.metadata?.name,
      pack.metadata?.label,
      pack.title,
      `${pack.metadata?.packageName || ""}.${pack.metadata?.name || ""}`
    ].filter(Boolean).map(value => String(value).toLowerCase());
    return values.includes(low) || values.some(value => value.endsWith(`.${low}`));
  });
  if (direct?.documentName === documentName) matches.unshift(direct);
  return matches;
}
function resolveItemPacks(ref){
  const packs = new Map();
  for (const raw of splitReferenceList(ref)){
    for (const pack of matchingPacks(normalizePackKey(raw), "Item")){
      packs.set(pack.collection, pack);
    }
  }
  return [...packs.values()];
}

function extractDroppedSourceRef(event, kind){
  const raw = event.dataTransfer?.getData("text/plain")?.trim() || "";
  if (!raw) return null;

  let data = null;
  try{ data = JSON.parse(raw); }catch{}

  if (data && typeof data === "object"){
    const type = String(data.type || "");
    if (kind === "table"){
      if (type === "RollTable"){
        return data.uuid || (data.pack ? `Compendium.${normalizePackKey(data.pack)}.RollTable.${data.id}` : (data.id ? `RollTable.${data.id}` : null));
      }
      if (type === "Compendium"){
        const key = normalizePackKey(data.id || data.collection || data.pack || "");
        const pack = game.packs.get(key);
        if (pack?.documentName === "RollTable") return pack.collection;
      }
      return null;
    }

    if (kind === "pack"){
      if (type === "Compendium"){
        const key = normalizePackKey(data.id || data.collection || data.pack || "");
        const pack = game.packs.get(key);
        return pack?.documentName === "Item" ? pack.collection : (key || null);
      }
      if (type === "Item"){
        const candidate = data.pack || (String(data.uuid || "").startsWith("Compendium.") ? data.uuid : "");
        const key = normalizePackKey(candidate);
        if (key) return key;
      }
      return null;
    }
  }

  const uuidMatch = raw.match(/@UUID\[([^\]]+)\]/i);
  const candidate = uuidMatch ? uuidMatch[1].trim() : raw;
  if (kind === "table" && /RollTable\./i.test(candidate)) return candidate;
  if (kind === "pack"){
    const key = normalizePackKey(candidate);
    if (game.packs.get(key)?.documentName === "Item") return key;
  }
  return null;
}

function appendSourceRef(input, ref){
  if (!input || !ref) return false;
  const existing = splitReferenceList(input.value);
  if (existing.some(entry => entry.toLowerCase() === ref.toLowerCase())) return false;
  const sep = input.tagName === "TEXTAREA" ? "\n" : ", ";
  input.value = existing.length ? `${input.value.trim()}${sep}${ref}` : ref;
  input.dispatchEvent(new Event("input", {bubbles: true}));
  input.dispatchEvent(new Event("change", {bubbles: true}));
  return true;
}

function bindSourceDropTarget(input, kind, onDropped = null){
  if (!input || input.dataset.venditSourceDropBound) return;
  input.dataset.venditSourceDropBound = kind;
  input.addEventListener("dragover", (event) => {
    event.preventDefault();
    input.classList.add("drop-hover");
  });
  input.addEventListener("dragleave", () => input.classList.remove("drop-hover"));
  input.addEventListener("drop", async (event) => {
    event.preventDefault();
    event.stopPropagation();
    input.classList.remove("drop-hover");
    const ref = extractDroppedSourceRef(event, kind);
    if (!ref){
      ui.notifications.warn(kind === "table"
        ? "Drop a RollTable here."
        : "Drop an Item Compendium Pack (or an Item from a pack) here.");
      return;
    }
    const added = appendSourceRef(input, ref);
    if (added && onDropped) await onDropped(ref);
  });
}

/* -------------------- RollTable resolver/draw -------------------- */
async function findSingleRollTable(ref){
  const candidate = String(ref || "").trim();
  if (!candidate) return null;

  try{
    const direct = await fromUuid(candidate);
    if (direct?.documentName === "RollTable") return direct;
  }catch{}

  if (candidate.includes("::")){
    const splitAt = candidate.indexOf("::");
    const packKey = candidate.slice(0, splitAt).replace(/^Compendium\./i, "").trim();
    const rest = candidate.slice(splitAt + 2).trim();
    if (!rest) return null;
    const low = rest.toLowerCase();
    for (const pack of matchingPacks(packKey, "RollTable")){
      try{
        const index = await pack.getIndex({fields:["name"]});
        const hit = index.find(entry => entry._id === rest)
          || index.find(entry => entry.name?.toLowerCase() === low)
          || index.find(entry => entry.name?.toLowerCase().includes(low));
        if (!hit) continue;
        const table = await pack.getDocument(hit._id);
        if (table) return table;
      }catch{}
    }
    return null;
  }

  const worldById = game.tables.get(candidate);
  if (worldById) return worldById;
  const low = candidate.toLowerCase();
  const worldByName = game.tables.find(table => table.name?.toLowerCase() === low)
    || game.tables.find(table => table.name?.toLowerCase().includes(low));
  if (worldByName) return worldByName;

  for (const pack of game.packs.filter(pack => pack.documentName === "RollTable")){
    try{
      const index = await pack.getIndex({fields:["name"]});
      const hit = index.find(entry => entry._id === candidate)
        || index.find(entry => entry.name?.toLowerCase() === low)
        || index.find(entry => entry.name?.toLowerCase().includes(low));
      if (hit) return pack.getDocument(hit._id);
    }catch{}
  }
  return null;
}
async function findRollTables(ref){
  const tables = [];
  const seen = new Set();
  for (const candidate of splitReferenceList(ref)){
    const table = await findSingleRollTable(candidate);
    if (!table || seen.has(table.uuid)) continue;
    seen.add(table.uuid);
    tables.push(table);
  }
  return tables;
}
async function findRollTable(ref){
  const tables = await findRollTables(ref);
  return tables[0] || null;
}
async function resolveTableResultDocument(result){
  if (!result) return null;

  try{
    let doc = result.document;
    if (doc && typeof doc.then === "function") doc = await doc;
    if (doc) return doc;
  }catch{}

  try{
    if (typeof result.getDocument === "function"){
      const doc = await result.getDocument();
      if (doc) return doc;
    }
  }catch{}

  if (result.documentUuid){
    const doc = await byUUID(result.documentUuid);
    if (doc) return doc;
  }

  const collection = String(result.documentCollection || result.collection || "").trim();
  const documentId = String(result.documentId || result.documentID || "").trim();
  if (collection && documentId){
    const normalizedCollection = collection.replace(/^Compendium\./i, "");
    const pack = game.packs.get(normalizedCollection);
    if (pack){
      try{
        const doc = await pack.getDocument(documentId);
        if (doc) return doc;
      }catch{}
    }
    if (["Item", "items"].includes(collection)){
      const doc = game.items.get(documentId);
      if (doc) return doc;
    }
    try{
      const doc = await fromUuid(`${collection}.${documentId}`);
      if (doc) return doc;
    }catch{}
  }

  const text = String(result.description || result.text || "");
  const uuidMatch = text.match(/@UUID\[([^\]]+)\]/i);
  if (uuidMatch){
    try{
      const doc = await fromUuid(uuidMatch[1]);
      if (doc) return doc;
    }catch{}
  }
  const compendiumMatch = text.match(/@Compendium\[([^\]]+)\]/i);
  if (compendiumMatch){
    const parts = compendiumMatch[1].split(".");
    const documentId = parts.pop();
    const packKey = parts.join(".");
    const pack = game.packs.get(packKey);
    if (pack && documentId){
      try{
        const doc = await pack.getDocument(documentId);
        if (doc) return doc;
      }catch{}
    }
  }
  return null;
}
async function drawFromTable(ref){
  const tables = await findRollTables(ref);
  if (!tables.length) return null;
  const table = randomFrom(tables);
  const roll = await table.roll({recursive:true});
  for (const result of shuffle(roll?.results || [])){
    const doc = await resolveTableResultDocument(result);
    if (doc) return doc;
  }
  return null;
}

// Read-only inspection shared with Bodega 2.4.0.
function sanitizePreviewDescription(value){
  const template = document.createElement("template");
  template.innerHTML = String(value || "");
  const allowed = new Set(["P","BR","DIV","SPAN","SECTION","B","STRONG","I","EM","U","S","DEL","SUB","SUP","UL","OL","LI","H1","H2","H3","H4","H5","H6","BLOCKQUOTE","PRE","CODE","HR","TABLE","THEAD","TBODY","TFOOT","TR","TH","TD"]);
  const blocked = new Set(["SCRIPT","STYLE","IFRAME","OBJECT","EMBED","FORM","INPUT","BUTTON","SELECT","TEXTAREA","SVG","MATH","TEMPLATE"]);
  const copy = (source, target) => {
    for (const node of source.childNodes){
      if (node.nodeType === 3){
        // Keep human labels without sending linked UUIDs to the preview client.
        const text = node.textContent.replace(/@(UUID|Item|Actor|JournalEntry|Macro|Embed)\[[^\]]*\](?:\{([^}]*)\})?/gi, (_, type, label) => label || "[Linked content]");
        target.appendChild(document.createTextNode(text));
      } else if (node.nodeType === 1){
        if (blocked.has(node.tagName) || node.classList.contains("secret") || node.hidden) continue;
        if (!allowed.has(node.tagName)){ copy(node, target); continue; }
        const clean = document.createElement(node.tagName.toLowerCase());
        for (const attr of ["colspan","rowspan"]){
          if (["TD","TH"].includes(node.tagName) && node.hasAttribute(attr)) clean.setAttribute(attr, String(Math.min(50, Math.max(1, Number(node.getAttribute(attr)) || 1))));
        }
        copy(node, clean);
        target.appendChild(clean);
      }
    }
  };
  const output = document.createElement("div");
  copy(template.content, output);
  return output.innerHTML;
}
function previewImagePath(value){
  const path = String(value || "").trim();
  return path && (/^https?:\/\//i.test(path) || !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(path)) ? path : "icons/svg/box.svg";
}
function buildShopPreview(source, stock){
  const sys = source?.system || {};
  const fields = [
    ["variety","Variety"], ["weaponType","Weapon type"], ["weaponSkill","Weapon skill"],
    ["damage","Damage"], ["rof","Rate of fire"], ["attackmod","Attack modifier"],
    ["handsReq","Hands required"], ["concealable","Concealable"], ["quality","Quality"],
    ["sp","Stopping power"], ["penalty","Armor penalty"], ["location","Location"],
    ["weight","Weight"], ["humanityLoss","Humanity loss"], ["installation","Installation"]
  ];
  const details = fields.flatMap(([key,label]) => {
    const value = sys[key];
    return value !== null && value !== undefined && value !== "" && ["string","number","boolean"].includes(typeof value)
      ? [{label, value:String(value)}] : [];
  });
  const description = typeof sys.description === "string" ? sys.description : sys.description?.value;
  return {
    name:String(stock.name || source.name || "Item"), img:previewImagePath(stock.img || source.img),
    kind:String(source.type || "Item"), marketPrice:getItemMarketPrice(source), offeredPrice:Number(stock.price || 0),
    details, description:sanitizePreviewDescription(description)
  };
}
async function resolveShopPreview(payload){
  const user = game.users?.get?.(payload?.userId);
  if (!user) throw new Error("The requesting user is no longer available.");
  const db = await loadAll();
  const shop = db.vendits?.[payload?.shopId];
  if (!shop) throw new Error("This Vendit is no longer available.");
  const buyer = payload?.buyerUuid ? await byUUID(payload.buyerUuid) : null;
  if (!user.isGM && (!buyer || !buyer.testUserPermission?.(user, "OWNER"))) throw new Error("Choose a customer character you control.");
  if (!user.isGM && shop.sceneOnly && shop.sceneId && shop.sceneId !== user.viewedScene) throw new Error("This Vendit is not available on your scene.");
  // Resolve the current stock entry, never an arbitrary client-supplied document.
  const stock = (shop.items || []).find(item => item.uuid === payload.itemUuid);
  if (!stock) throw new Error("That item changed. Re-open the Vendit and try again.");
  const source = await byUUID(stock.uuid);
  if (!source || source.documentName !== "Item") throw new Error("The source item is no longer available for inspection.");
  if (!game.user?.isGM && !source.testUserPermission?.(game.user, "OBSERVER")) throw new Error("An active GM is needed to preview this item.");
  return buildShopPreview(source, stock);
}
function showShopPreview(preview, accent){
  const bodyId = `vendit-preview-${makeId()}`;
  const style = document.createElement("style");
  style.textContent = makeCSS(bodyId, accent) + `
    #${bodyId} .preview-head{display:flex;align-items:center;gap:14px;padding:14px}
    #${bodyId} .preview-head img{width:72px;height:72px;object-fit:contain}
    #${bodyId} .preview-name{font-size:20px;font-weight:800;overflow-wrap:anywhere}
    #${bodyId} .preview-details{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px;padding:14px}
    #${bodyId} .preview-description{padding:14px;max-height:55vh;overflow:auto;overflow-wrap:anywhere;white-space:normal}
    #${bodyId} .preview-description table{width:100%;border-collapse:collapse;display:block;overflow:auto}
    #${bodyId} .preview-description th,#${bodyId} .preview-description td{padding:6px;border:1px solid var(--accent)}
    #${bodyId} .preview-description pre{white-space:pre-wrap}
  `;
  const content = `<div id="${bodyId}"><div class="wrap">
    <div class="card preview-head"><img src="${esc(previewImagePath(preview.img))}" alt=""><div><div class="preview-name">${esc(preview.name)}</div><div class="muted">${esc(preview.kind)} • Market value ${esc(preview.marketPrice)} eb • Vendit price ${esc(preview.offeredPrice)} eb</div><div class="muted">Read-only item preview</div></div></div>
    ${preview.details?.length ? `<div class="card preview-details">${preview.details.map(d=>`<div><b>${esc(d.label)}:</b> ${esc(d.value)}</div>`).join("")}</div>` : ""}
    <div class="card preview-description">${sanitizePreviewDescription(preview.description) || '<p class="muted">No description provided.</p>'}</div>
  </div></div>`;
  return openVenditDialog({
    title: "Vendit — Item Preview",
    content,
    bodyId,
    accent,
    style,
    width: 720,
    resizable: true,
    autosize: false
  });
}
async function openStockPreview(shop, stock, buyer, accent){
  const payload = {nonce:purchaseNonce(), userId:game.user.id, shopId:shop.id, buyerUuid:buyer.uuid, itemUuid:stock.uuid};
  if (game.user.isGM || !game.users?.activeGM) return showShopPreview(await resolveShopPreview(payload), accent);
  const result = await new Promise((resolve,reject)=>{
    const timeout = setTimeout(()=>{game.socket.off(SOCKET, onResult); reject(new Error("The GM did not respond to the item preview. Try again."));}, 8000);
    const onResult = message => {
      if (message?.op !== "preview-result" || message.nonce !== payload.nonce || message.userId !== game.user.id) return;
      clearTimeout(timeout); game.socket.off(SOCKET,onResult);
      if (message.preview) resolve(message.preview); else reject(new Error(message.message || "Item preview unavailable."));
    };
    game.socket.on(SOCKET,onResult);
    game.socket.emit(SOCKET,{op:"item-preview",payload});
  });
  return showShopPreview(result,accent);
}


/* -------------------- theme -------------------- */
function venditThemeTokens(accent="#00FFF7"){
  const is2045 = String(accent).toUpperCase() === "#E64539";
  return is2045
    ? {
        is2045: true,
        accent: "#888888",
        secondary: "#E64539",
        badgeText: "#B4BABE",
        badgeBorder: "#888888",
        bg: "#0F1519",
        bgDeep: "#0B1013",
        panel: "#1B1F21",
        panel2: "#23282B",
        text: "#E7EDEF",
        muted: "#A6ADB1",
        line: "#3A4145",
        danger: "#FF5F67",
        grid: "rgba(255, 255, 255, 0.032)",
        bannerBg: "#E64539",
        bannerText: "#0D1113"
      }
    : {
        is2045: false,
        accent: "#00E2FF",
        secondary: "#F8EC32",
        badgeText: "#00E2FF",
        badgeBorder: "#00E2FF",
        bg: "#0F1519",
        bgDeep: "#0B1013",
        panel: "#151B1F",
        panel2: "#1A2329",
        text: "#E7EDEF",
        muted: "#B8C3C8",
        line: "#34464E",
        danger: "#FF5F67",
        grid: "rgba(0, 226, 255, 0.035)",
        bannerBg: "#F8EC32",
        bannerText: "#0D1113"
      };
}

function makeCSS(bodyId, accent="#00FFF7"){
  const t = venditThemeTokens(accent);
  return `
.dialog-host-${bodyId}{
  --accent:${t.accent}; --secondary:${t.secondary}; --bg:${t.bg}; --bg-deep:${t.bgDeep};
  --panel:${t.panel}; --panel2:${t.panel2}; --text:${t.text}; --muted:${t.muted};
  --line:${t.line}; --danger:${t.danger}; --edge:${t.line};
  --banner-bg:${t.bannerBg}; --banner-text:${t.bannerText};
  max-width:96vw;
  max-height:min(920px, calc(100vh - 24px)) !important;
  display:flex !important; flex-direction:column !important;
  font-family:Arial, Helvetica, sans-serif;
}
.dialog-host-${bodyId} .window-header{
  flex:0 0 auto !important;
  background:var(--bg-deep) !important; color:var(--text) !important;
  border:1px solid var(--line) !important; border-top:3px solid var(--secondary) !important; border-bottom:1px solid var(--line) !important;
  border-radius:4px 4px 0 0 !important;
}
.dialog-host-${bodyId} .window-title,
.dialog-host-${bodyId} .window-header .close,
.dialog-host-${bodyId} .window-header .popout{ color:var(--text) !important; font-weight:800; }
.dialog-host-${bodyId} .window-content{
  display:flex !important; flex-direction:column !important;
  flex:1 1 auto !important; min-height:0 !important; overflow:hidden !important;
  color:var(--text) !important;
  background-color:var(--bg) !important;
  background-image:
    linear-gradient(${t.grid} 1px, transparent 1px),
    linear-gradient(90deg, ${t.grid} 1px, transparent 1px) !important;
  background-size:20px 20px !important;
  border-left:1px solid var(--line) !important; border-right:1px solid var(--line) !important;
  padding:10px !important;
}
.dialog-host-${bodyId} .dialog-form{
  display:flex !important; flex-direction:column !important;
  flex:1 1 auto !important; min-height:0 !important; overflow:hidden !important;
  gap:0 !important; margin:0 !important; padding:0 !important;
}
.dialog-host-${bodyId} .dialog-content{
  flex:1 1 auto !important; min-height:0 !important;
  overflow-y:auto !important; overflow-x:hidden !important;
  gap:0 !important; margin:0 !important; padding:0 4px 0 0 !important;
  scrollbar-color:var(--accent) var(--bg-deep); scrollbar-width:thin;
}
.dialog-host-${bodyId}.dialog .dialog-content{
  flex:1 1 auto !important; min-height:0 !important;
  overflow-y:auto !important; overflow-x:hidden !important;
}
.dialog-host-${bodyId} .dialog-buttons,
.dialog-host-${bodyId} .form-footer{
  flex:0 0 auto !important; gap:8px !important; padding:8px 12px !important; margin:0 !important;
  background:var(--bg-deep) !important; border:1px solid var(--line) !important; border-top:2px solid var(--secondary) !important;
  border-radius:0 0 4px 4px !important;
}
.dialog-host-${bodyId} .dialog-button,
.dialog-host-${bodyId} .form-footer button{
  flex:0 0 auto !important; width:auto !important; min-width:106px !important; height:34px !important;
  margin:0 !important; padding:0 16px !important;
  border:1px solid var(--line) !important; border-left:2px solid var(--accent) !important;
  border-radius:2px !important; background:var(--panel) !important; color:var(--secondary) !important;
  font-weight:800 !important; text-transform:uppercase !important; letter-spacing:.08em !important; box-shadow:none !important;
}
.dialog-host-${bodyId} .dialog-button:hover,
.dialog-host-${bodyId} .dialog-button:focus,
.dialog-host-${bodyId} .form-footer button:hover,
.dialog-host-${bodyId} .form-footer button:focus{
  color:var(--bg-deep) !important; background:var(--accent) !important; border-color:var(--accent) !important;
}

#${bodyId}{
  --accent:${t.accent}; --secondary:${t.secondary}; --bg:${t.bg}; --bg-deep:${t.bgDeep};
  --panel:${t.panel}; --panel2:${t.panel2}; --text:${t.text}; --muted:${t.muted};
  --line:${t.line}; --danger:${t.danger}; --banner-bg:${t.bannerBg}; --banner-text:${t.bannerText};
  color:var(--text); color-scheme:dark;
}
#${bodyId} *{ box-sizing:border-box; }
#${bodyId} .wrap{ display:flex; flex-direction:column; gap:10px; min-width:0; color:var(--text); }
#${bodyId} .ct-banner{
  display:flex; align-items:center; justify-content:space-between;
  min-height:60px; padding:10px 16px;
  color:var(--banner-text); background:var(--banner-bg);
  clip-path:polygon(0 0, 100% 0, 100% 72%, 97% 100%, 0 100%);
}
#${bodyId} .ct-banner .kicker{ display:block; font-size:10px; font-weight:800; letter-spacing:.18em; opacity:.85; text-transform:uppercase; }
#${bodyId} .ct-banner h2{ margin:2px 0 0; color:var(--banner-text); font-family:Arial, Helvetica, sans-serif !important; font-size:22px; line-height:1.05; font-weight:900; letter-spacing:.04em; text-transform:uppercase; border:0; }
#${bodyId} .ct-banner > i{ font-size:28px; opacity:.9; }
#${bodyId} .title{font-size:20px;font-weight:900;line-height:1.05;color:var(--secondary);text-transform:uppercase;letter-spacing:.06em;margin:0}
#${bodyId} .section-title{font-size:13px;font-weight:900;letter-spacing:.08em;text-transform:uppercase;color:var(--secondary);margin:0 0 8px}
#${bodyId} .muted{font-size:12px;color:var(--muted);opacity:1;line-height:1.35}
#${bodyId} .badge{display:inline-flex;align-items:center;border:1px solid ${t.badgeBorder};border-radius:2px;padding:1px 6px;font-size:10px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;color:${t.badgeText};background:var(--bg-deep)}
#${bodyId} .badge.secondary{border-color:var(--secondary);color:var(--secondary)}
#${bodyId} .badge.missing{border-color:var(--danger);color:var(--danger);background:rgba(255,95,103,.12)}
#${bodyId} code{color:var(--secondary);background:var(--bg-deep);border:1px solid var(--line);border-radius:2px;padding:2px 5px;user-select:all}
#${bodyId} .row{display:flex;gap:8px;align-items:center;flex-wrap:wrap;min-width:0}
#${bodyId} .toolbar{display:flex;gap:6px;align-items:center;flex-wrap:wrap;padding:8px;background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:2px}
#${bodyId} .grid2{display:grid;grid-template-columns:minmax(0,1fr) auto;gap:10px;align-items:center;min-width:0}
#${bodyId} .field-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;align-items:end}
#${bodyId} .source-grid{display:grid;grid-template-columns:minmax(190px,.42fr) minmax(320px,1.58fr);gap:9px;align-items:end}
#${bodyId} .identity-grid{grid-template-columns:minmax(320px,1fr) 240px;max-width:760px;width:100%;gap:10px}
#${bodyId} .identity-grid .identity-name, #${bodyId} .identity-grid .identity-id{width:100%!important;max-width:none!important}
#${bodyId} .action-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(195px,1fr));gap:7px;align-items:stretch}
#${bodyId} .action-grid .btn{width:100% !important;min-width:0;min-height:38px;white-space:normal;line-height:1.15;overflow-wrap:anywhere;text-align:center}
#${bodyId} label{display:flex;flex-direction:column;gap:4px;min-width:0;color:var(--muted);font-size:12px;font-weight:750}
#${bodyId} label.inline{flex-direction:row;align-items:center;gap:7px;color:var(--text)}
#${bodyId} input, #${bodyId} select, #${bodyId} textarea{
  width:100%; min-width:0; min-height:34px; padding:6px 8px !important;
  background:var(--bg-deep) !important; color:var(--text) !important; caret-color:var(--secondary);
  border:1px solid var(--line) !important; border-radius:2px !important; box-shadow:none !important;
}
#${bodyId} select{appearance:auto !important;-webkit-appearance:auto !important;padding-right:28px !important}
#${bodyId} select option{background:var(--bg-deep) !important;color:var(--text) !important}
#${bodyId} input:focus, #${bodyId} select:focus, #${bodyId} textarea:focus{border-color:var(--accent) !important;outline:none !important;box-shadow:0 0 0 1px var(--accent) !important}
#${bodyId} input[type="number"]{text-align:right;min-width:78px}
#${bodyId} input[type="checkbox"]{
  width:18px !important; height:18px !important; min-height:18px !important;
  flex:0 0 18px; margin:0 !important; padding:0 !important;
  border:0 !important; background:transparent !important;
  appearance:auto !important; -webkit-appearance:auto !important;
  accent-color:var(--accent);
}
#${bodyId} input[type="checkbox"]::before,
#${bodyId} input[type="checkbox"]::after{ display:none !important; content:none !important; }
#${bodyId} .drop-hover{ border-color:var(--secondary) !important; box-shadow:0 0 0 1px var(--secondary) !important; }
#${bodyId} textarea{min-height:68px;resize:vertical}
#${bodyId} .btn{
  width:auto !important;flex:0 0 auto;min-height:32px;padding:6px 11px;background:var(--panel);color:var(--secondary);
  border:1px solid var(--line);border-left:2px solid var(--accent);border-radius:2px;
  font-weight:800;font-size:12px;text-transform:uppercase;letter-spacing:.05em;
  cursor:pointer;white-space:nowrap;box-shadow:none;
  clip-path:polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 0 100%);
}
#${bodyId} .btn:hover:not([disabled]), #${bodyId} .btn:focus:not([disabled]){
  color:var(--bg-deep) !important;background:var(--accent) !important;border-color:var(--accent) !important;
}
#${bodyId} .btn[disabled]{opacity:.42;cursor:not-allowed}
#${bodyId} .btn.secondary{border-left-color:var(--secondary);color:var(--secondary)}
#${bodyId} .btn.danger{border-left-color:var(--danger);color:var(--danger)}
#${bodyId} .btn.danger:hover:not([disabled]){background:var(--danger) !important;border-color:var(--danger) !important;color:#120507 !important}
#${bodyId} .icon-btn{flex:0 0 32px!important;width:32px!important;min-width:32px!important;max-width:32px!important;height:32px!important;min-height:32px!important;padding:0!important;display:inline-grid!important;place-items:center}

/* Manager filter bar & collapsible scene groups */
#${bodyId} .manager-filter-bar{
  display:flex; flex-direction:column; gap:7px; padding:9px 10px;
  background:var(--panel); border:1px solid var(--line); border-left:3px solid var(--accent); border-radius:2px;
}
#${bodyId} .manager-search-row{ display:flex; gap:8px; align-items:center; }
#${bodyId} .manager-search-wrap{ position:relative; flex:1 1 240px; min-width:180px; }
#${bodyId} .manager-search-wrap > i{ position:absolute; top:10px; left:10px; color:var(--accent); pointer-events:none; }
#${bodyId} .manager-search{ width:100%; padding-left:30px !important; height:34px; }
#${bodyId} .manager-count{ font-size:11px; font-weight:800; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; white-space:nowrap; }
#${bodyId} .filter-chips{ display:flex; gap:5px; flex-wrap:wrap; }
#${bodyId} .filter-chip{
  width:auto !important; flex:0 0 auto; height:28px; min-height:28px; padding:0 10px; font-size:11px; font-weight:800;
  text-transform:uppercase; letter-spacing:.06em; cursor:pointer;
  color:var(--text); background:var(--bg-deep); border:1px solid var(--line); border-bottom:2px solid var(--accent);
  clip-path:polygon(0 0, calc(100% - 6px) 0, 100% 6px, 100% 100%, 0 100%);
}
#${bodyId} .filter-chip.active{ color:var(--banner-text) !important; background:var(--secondary) !important; border-color:var(--secondary) !important; border-bottom-color:var(--bg-deep) !important; }
#${bodyId} .filter-chip:hover{ color:var(--bg-deep) !important; background:var(--accent) !important; border-color:var(--accent) !important; }
#${bodyId} .scene-group{ border:1px solid var(--line); border-radius:2px; background:rgba(0,0,0,.18); }
#${bodyId} .scene-group > summary{
  list-style:none; cursor:pointer; display:flex; align-items:center; justify-content:space-between; gap:8px;
  padding:7px 10px; background:var(--panel2); border-bottom:1px solid var(--line);
  color:var(--secondary); font-size:12px; font-weight:800; letter-spacing:.08em; text-transform:uppercase;
  user-select:none;
}
#${bodyId} .scene-group > summary::-webkit-details-marker{ display:none; }
#${bodyId} .scene-group > summary .scene-caret{ color:var(--accent); margin-right:6px; transition:transform .15s; display:inline-block; }
#${bodyId} .scene-group[open] > summary .scene-caret{ transform:rotate(90deg); }
#${bodyId} .scene-group-body{ display:flex; flex-direction:column; gap:6px; padding:7px; }
#${bodyId} .manager-card{ padding:7px 10px !important; }

/* Scrollable item search picker */
#${bodyId} .v-search-wrap{ position:relative; flex:1 1 300px; min-width:220px; }
#${bodyId} .v-search-results{
  margin-top:4px; max-height:240px; overflow-y:auto; overflow-x:hidden;
  border:1px solid var(--accent); border-radius:2px; background:var(--bg-deep); padding:4px;
  scrollbar-width:thin; scrollbar-color:var(--accent) var(--bg-deep);
}
#${bodyId} .v-search-results[hidden]{ display:none !important; }
#${bodyId} .v-search-count{ padding:3px 6px 5px; font-size:10.5px; font-weight:800; color:var(--muted); text-transform:uppercase; letter-spacing:.08em; border-bottom:1px solid var(--line); margin-bottom:4px; }
#${bodyId} .v-search-hit{
  width:100%; min-height:36px; display:grid; grid-template-columns:28px minmax(0,1fr) auto auto;
  align-items:center; gap:8px; padding:4px 7px; margin:0 0 3px;
  background:var(--panel); color:var(--text); border:1px solid var(--line); border-left:2px solid var(--secondary);
  border-radius:2px; text-align:left; cursor:pointer;
}
#${bodyId} .v-search-hit:last-child{ margin-bottom:0; }
#${bodyId} .v-search-hit:hover{ border-color:var(--accent); background:var(--panel2); color:var(--secondary); }
#${bodyId} .v-search-hit img{ width:28px; height:28px; object-fit:cover; border:1px solid var(--line); border-radius:2px; }
#${bodyId} .v-search-hit .hit-name{ font-weight:700; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
#${bodyId} .v-search-hit .hit-price{ color:var(--secondary); font-weight:800; font-size:11.5px; white-space:nowrap; }
#${bodyId} .v-search-hit .src{ color:var(--accent); font-size:10px; font-weight:800; text-transform:uppercase; white-space:nowrap; padding:1px 5px; border:1px solid var(--line); background:var(--bg-deep); }

#${bodyId} .list{display:flex;flex-direction:column;gap:7px;overflow:visible;min-width:0}
#${bodyId} .card{background:var(--panel);border:1px solid var(--line);border-left:3px solid var(--secondary);border-radius:2px;padding:9px 10px;min-width:0}
#${bodyId} .card.feature{border-left:4px solid var(--accent)}
#${bodyId} .item-row{display:grid;grid-template-columns:minmax(0,1fr) auto;align-items:center;gap:12px;min-width:0}
#${bodyId} .item-left{display:flex;align-items:center;gap:10px;min-width:0}
#${bodyId} .item-copy{min-width:0;flex:1 1 auto}
#${bodyId} .thumb{width:42px;height:42px;flex:0 0 42px;border-radius:2px;object-fit:cover;background:var(--bg-deep);border:1px solid color-mix(in srgb,var(--accent) 55%,var(--line))}
#${bodyId} .name{font-weight:800;color:var(--secondary);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#${bodyId} .item-controls{display:flex;align-items:end;justify-content:flex-end;gap:6px;flex-wrap:wrap;min-width:0}
#${bodyId} .item-controls label{width:auto;min-width:72px}
#${bodyId} .drop{padding:11px;border:1px dashed var(--accent);border-radius:2px;text-align:center;color:var(--muted);background:var(--bg-deep)}
#${bodyId} .drop.drag{border-color:var(--secondary);color:var(--secondary);background:var(--panel2)}
#${bodyId} .status-strip{display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;padding:7px 10px;background:var(--panel2);border:1px solid var(--line);border-left:3px solid var(--accent);color:var(--muted);font-size:12px}

/* Vendit player machine shell */
#${bodyId} .machine-shell{display:flex;flex-direction:column;gap:10px}
#${bodyId} .machine-header{position:relative;overflow:hidden;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:14px;align-items:center;padding:12px 14px;background:var(--panel);border:1px solid var(--line);border-left:4px solid var(--secondary);border-radius:2px}
#${bodyId} .machine-kicker{color:var(--accent);font-size:10px;font-weight:800;letter-spacing:.16em;text-transform:uppercase}
#${bodyId} .machine-title{color:var(--secondary);font-size:22px;font-weight:900;line-height:1.05;text-transform:uppercase;overflow-wrap:anywhere}
#${bodyId} .machine-sub{margin-top:4px;color:var(--muted);font-size:11px;letter-spacing:.06em}
#${bodyId} .machine-buyer{min-width:190px;padding:7px 10px;background:var(--bg-deep);border:1px solid var(--line);border-left:3px solid var(--accent);border-radius:2px;text-align:right}
#${bodyId} .machine-buyer span{display:block;color:var(--muted);font-size:9px;font-weight:800;letter-spacing:.12em}
#${bodyId} .machine-buyer b{display:block;margin-top:2px;color:var(--secondary);font-size:13px;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
#${bodyId} .product-card{padding:0!important;overflow:hidden;border-left:3px solid var(--secondary)!important}
#${bodyId} .product-card .item-row{padding:8px 10px}
#${bodyId} .product-meta{display:flex;gap:7px;align-items:center;flex-wrap:wrap;margin-top:4px;color:var(--muted);font-size:11px}
#${bodyId} .price{color:var(--text);font-size:15px;font-weight:900}
#${bodyId} .stock{color:var(--muted);font-weight:750}
#${bodyId} .inspect-image{border:0;background:transparent;box-shadow:none;padding:0;margin:0;min-width:42px;width:42px;height:42px;flex:0 0 42px;cursor:pointer}
#${bodyId} button.inspect-name{display:block;text-align:left;border:0;background:transparent;box-shadow:none;padding:0;margin:0;color:var(--secondary);font-size:13.5px;font-weight:800;width:auto;max-width:100%;line-height:1.35;cursor:pointer}
#${bodyId} .inspect-name:hover{text-decoration:underline;color:var(--accent)}
#${bodyId} [data-inspect]:focus-visible{outline:2px solid var(--accent);outline-offset:3px}
#${bodyId} .buy{min-width:104px;height:34px;border-left-color:var(--accent);color:var(--secondary);font-weight:900}

@media(max-width:980px){
  #${bodyId} .action-grid{grid-template-columns:repeat(auto-fit,minmax(185px,1fr))}
}
@media(max-width:820px){
  #${bodyId} .source-grid{grid-template-columns:1fr}
  #${bodyId} .identity-grid{max-width:none}
  #${bodyId} .grid2{grid-template-columns:1fr}
  #${bodyId} .item-row{grid-template-columns:1fr}
  #${bodyId} .item-controls{justify-content:flex-start}
  #${bodyId} .machine-header{grid-template-columns:1fr}
  #${bodyId} .machine-buyer{text-align:left;min-width:0}
}
`;
}

function forceFooterButtons(app, accent){
  const t = venditThemeTokens(accent);
  const btns = app.querySelectorAll(".dialog-buttons .dialog-button, .form-footer button");
  for (const b of btns){
    Object.assign(b.style, {
      fontFamily:"Arial, Helvetica, sans-serif",
      fontSize:"12px",
      height:"34px",
      minHeight:"34px",
      lineHeight:"1.15",
      background: t.panel,
      color: t.secondary,
      border: `1px solid ${t.line}`,
      borderLeft: `2px solid ${t.accent}`
    });
  }
}

/* -------------------- autosize (single scrollbar; no dead space) -------------------- */
function autosizeDialog(appEl, bodyId){
  const app = appEl?.[0] ?? appEl; if (!app) return;
  const header  = app.querySelector(".window-header");
  const footer  = app.querySelector(".dialog-buttons, .form-footer");
  const content = app.querySelector(".window-content");
  const wrap    = content?.querySelector(`#${bodyId} .wrap`);
  if (!content || !wrap) return;

  const preferred = bodyId.includes("dynamic-") ? 980
    : bodyId.includes("network-") ? 900
    : bodyId.includes("edit-") ? 940
    : bodyId.includes("shop-") ? 800
    : 840;
  const pad = 24;
  const measuredW = Math.ceil(Math.max(wrap.scrollWidth + pad, preferred));
  const fixedW = Number(app.dataset.venditFixedW || 0) || Math.min(measuredW, 1180);
  app.dataset.venditFixedW = String(fixedW);
  app.style.width = `${Math.min(fixedW, Math.max(640, window.innerWidth - 28))}px`;
  app.style.maxWidth = "96vw";

  const hH = header?.offsetHeight ?? 36;
  const fH = footer?.offsetHeight ?? 52;
  const margin = 18;
  const natural = wrap.scrollHeight + hH + fH + margin;
  const cap = Math.max(380, Math.min(window.innerHeight - 24, 920));

  app.style.maxHeight = `${cap}px`;
  if (natural <= cap){
    app.style.height = "auto";
  } else {
    app.style.height = `${Math.min(natural, cap)}px`;
  }
}
function observeResize(app, bodyId){
  const content= (app?.[0] ?? app)?.querySelector(".window-content");
  if (!content) return;
  let t=null;
  const mo = new MutationObserver(()=>{ clearTimeout(t); t=setTimeout(()=>autosizeDialog(app, bodyId), 30); });
  mo.observe(content, { childList:true, subtree:true, attributes:true });
  return mo;
}

/* -------------------- close lifecycle --------------------
 * Foundry keeps Dialog v1 applications in the DOM briefly while they close.
 * Removing Vendit's scoped stylesheet/host class synchronously during the
 * close callback lets the still-visible window fall back to core Foundry CSS,
 * which can momentarily enlarge images and flash the default grey background.
 * Hide the application inline first, then clean our transient CSS up only after
 * Foundry has had time to finish removing the window.
 */
function cleanupDialogAfterClose(appEl, {bodyId="", style=null, observer=null, delay=450}={}){
  const app = appEl?.element?.[0] ?? appEl?.[0] ?? appEl ?? null;
  try{ observer?.disconnect?.(); }catch{}

  if (app instanceof HTMLElement){
    // Inline !important survives removal of Vendit's stylesheet and prevents
    // a single-frame Foundry/default-theme restyle during the close animation.
    app.style.setProperty("visibility", "hidden", "important");
    app.style.setProperty("opacity", "0", "important");
    app.style.setProperty("pointer-events", "none", "important");
    app.setAttribute("aria-hidden", "true");
  }

  setTimeout(()=>{
    try{ style?.remove?.(); }catch{}
    try{ if (app instanceof HTMLElement && bodyId) app.classList.remove(`dialog-host-${bodyId}`); }catch{}
  }, Math.max(250, Number(delay)||450));
}

function openVenditDialog({
  title,
  content,
  bodyId,
  accent,
  style,
  width = null,
  resizable = true,
  autosize = true,
  onSave = null,
  onRender = null,
  onClose = null
}){
  let observer = null;
  let closed = false;
  const hostClass = `dialog-host-${bodyId}`;
  const DialogV2 = Number(game.release?.generation ?? 12) >= 13 ? foundry?.applications?.api?.DialogV2 : null;

  const guardButtons = (root) => {
    for (const btn of root.querySelectorAll("button:not([type])")) btn.type = "button";
  };

  const attach = (appEl) => {
    if (!appEl) return;
    if (style && !style.isConnected) document.head.appendChild(style);
    appEl.classList.add(hostClass);
    forceFooterButtons(appEl, accent);
    const root = appEl.querySelector(`#${bodyId}`);
    if (root){
      guardButtons(root);
      if (!root.dataset.venditEnterGuard){
        root.dataset.venditEnterGuard = "1";
        root.addEventListener("keydown", (event) => {
          if (event.key === "Enter" && event.target?.tagName === "INPUT"){
            event.preventDefault();
          }
        });
        const btnObserver = new MutationObserver(() => guardButtons(root));
        btnObserver.observe(root, {childList: true, subtree: true});
        appEl._venditBtnObserver?.disconnect?.();
        appEl._venditBtnObserver = btnObserver;
      }
    }
    if (autosize){
      autosizeDialog(appEl, bodyId);
      requestAnimationFrame(() => autosizeDialog(appEl, bodyId));
      observer?.disconnect?.();
      observer = observeResize(appEl, bodyId);
    }
    if (root && onRender) onRender(root, appEl);
  };

  const finishClose = (appEl) => {
    if (closed) return;
    closed = true;
    try{ appEl?._venditBtnObserver?.disconnect?.(); }catch{}
    cleanupDialogAfterClose(appEl, {bodyId, style, observer});
    if (onClose) onClose();
  };

  if (DialogV2){
    const buttons = [];
    if (onSave){
      buttons.push({
        action: "save",
        label: "Save",
        callback: async (event, button, dialog) => {
          const host = dialog?.element ?? dialog ?? dlg.element;
          const root = host?.querySelector?.(`#${bodyId}`);
          if (root) return onSave(root, host);
        }
      });
    }
    buttons.push({action: "close", label: "Close"});
    const position = {height: "auto"};
    if (width) position.width = width;
    if (style && !style.isConnected) document.head.appendChild(style);
    const dlg = new DialogV2({
      window: {title, resizable},
      content,
      buttons,
      position,
      classes: [hostClass]
    });
    dlg.addEventListener("render", () => {
      attach(dlg.element);
      requestAnimationFrame(() => {
        const el = dlg.element;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.top < 12) el.style.top = "12px";
      });
    });
    dlg.addEventListener("close", () => finishClose(dlg.element));
    dlg.render({force: true});
    return dlg;
  }

  const buttons = {};
  if (onSave){
    buttons.save = {
      label: "Save",
      callback: async (html) => {
        const root = html[0].querySelector(`#${bodyId}`);
        if (root) return onSave(root, html[0].closest(".app"));
      }
    };
  }
  buttons.close = {label: "Close"};
  const options = {resizable};
  if (width) options.width = width;
  const dlg = new Dialog({
    title,
    content,
    buttons,
    render: (html) => attach(html[0].closest(".app")),
    close: (html) => finishClose(html?.[0]?.closest?.(".app") ?? html)
  }, options);
  dlg.render(true);
  return dlg;
}

async function confirmVenditAction({title, content}){
  const DialogV2 = Number(game.release?.generation ?? 12) >= 13 ? foundry?.applications?.api?.DialogV2 : null;
  if (DialogV2?.confirm){
    return !!(await DialogV2.confirm({
      window: {title},
      content,
      yes: {default: false},
      rejectClose: false
    }));
  }
  return !!(await Dialog.confirm({
    title,
    content,
    yes: () => true,
    no: () => false,
    defaultYes: false
  }));
}

/* -------------------- quick add search helpers -------------------- */
async function findItemByNameFromPack(packKey, name){
  const packs = resolveItemPacks(packKey);
  if (!packs.length || !name) return null;
  const low = name.toLowerCase();
  const indexed = [];
  for (const pack of packs){
    try{ indexed.push([pack, await pack.getIndex({fields:["name","img","system.price"]})]); }
    catch{}
  }
  for (const [pack, index] of indexed){
    const hit = index.find(entry => entry.name?.toLowerCase() === low);
    if (hit) return pack.getDocument(hit._id);
  }
  for (const [pack, index] of indexed){
    const hit = index.find(entry => entry.name?.toLowerCase().includes(low));
    if (hit) return pack.getDocument(hit._id);
  }
  return null;
}
async function drawItemFromPack(packRef){
  const candidates = [];
  for (const pack of resolveItemPacks(packRef)){
    try{
      const index = await pack.getIndex({fields:["name","img"]});
      for (const entry of index) candidates.push([pack, entry]);
    }catch{}
  }
  const choice = randomFrom(candidates);
  if (!choice) return null;
  return choice[0].getDocument(choice[1]._id);
}
async function findItemAnywhere(name){
  const world = game.items.getName(name) || game.items.find(i=>i.name?.toLowerCase().includes(name.toLowerCase()));
  if (world) return world;
  for (const p of game.packs.filter(x=>x.documentName==="Item")){
    const idx = await p.getIndex({fields:["name"]});
    const hit = idx.find(e=>e.name?.toLowerCase()===name.toLowerCase()) || idx.find(e=>e.name?.toLowerCase().includes(name.toLowerCase()));
    if (hit) return await p.getDocument(hit._id);
  }
  return null;
}

/* -------------------- dynamic stock, pricing, tile binding, and CitiNet -------------------- */
const clampInt = (value, min, max) => Math.min(max, Math.max(min, Number.parseInt(value, 10) || 0));
const randomInt = (min, max) => {
  const low = Math.ceil(Math.min(min, max));
  const high = Math.floor(Math.max(min, max));
  return Math.floor(Math.random() * (high - low + 1)) + low;
};
const shuffle = (values) => {
  const copy = [...values];
  for (let i = copy.length - 1; i > 0; i--){
    const j = Math.floor(Math.random() * (i + 1));
    [copy[i], copy[j]] = [copy[j], copy[i]];
  }
  return copy;
};
function getItemMarketPrice(doc){
  const raw = doc?.system?.price?.market ?? doc?.system?.price ?? 0;
  return Math.max(0, Number(raw) || 0);
}
function weightedPriceFactor(){
  const roll = Math.random();
  if (roll < 0.08){
    // Discounts are rare and strongly weighted toward 99%, with a tiny chance of a real bargain.
    return Math.max(75, 99 - Math.floor(Math.pow(Math.random(), 2) * 25));
  }
  if (roll < 0.63) return 100;
  return randomInt(101, 115);
}
function priceFromFactor(basePrice, factor){
  const base = Math.max(0, Number(basePrice) || 0);
  if (base === 0) return 0;
  return Math.max(1, Math.round(base * (Number(factor) || 100) / 100));
}
function normalizeDynamicBounds(dynamic){
  dynamic.minItems = clampInt(dynamic.minItems, 1, 50);
  dynamic.maxItems = clampInt(dynamic.maxItems, dynamic.minItems, 50);
  dynamic.qtyMin = clampInt(dynamic.qtyMin, 0, 999);
  dynamic.qtyMax = clampInt(dynamic.qtyMax, dynamic.qtyMin, 999);
  dynamic.cycleDaysMin = clampInt(dynamic.cycleDaysMin, 1, 365);
  dynamic.cycleDaysMax = clampInt(dynamic.cycleDaysMax, dynamic.cycleDaysMin, 365);
  return dynamic;
}
function getSimpleCalendar(){
  return globalThis.SimpleCalendar?.api ? globalThis.SimpleCalendar : null;
}
function calendarTimestamp(){
  const sc = getSimpleCalendar();
  try{ return Number(sc?.api?.timestamp?.() ?? 0); }catch{ return 0; }
}
function calendarDate(){
  const sc = getSimpleCalendar();
  try{ return sc?.api?.currentDateTime?.() ?? null; }catch{ return null; }
}
function calendarDayKey(date = calendarDate()){
  if (!date) return "";
  return `${date.year}:${date.month}:${date.day}`;
}
function calendarDayStart(date = calendarDate()){
  const sc = getSimpleCalendar();
  if (!sc || !date) return 0;
  try{
    return Number(sc.api.dateToTimestamp({
      year:date.year, month:date.month, day:date.day,
      hour:0, minute:0, seconds:0
    }) || 0);
  }catch{ return 0; }
}
function calendarTimeConfig(){
  const sc = getSimpleCalendar();
  try{
    return sc?.api?.getTimeConfiguration?.() || {
      hoursInDay:24, minutesInHour:60, secondsInMinute:60
    };
  }catch{
    return {hoursInDay:24, minutesInHour:60, secondsInMinute:60};
  }
}
function calendarDaySeconds(){
  const cfg = calendarTimeConfig();
  return Math.max(1,
    Number(cfg.hoursInDay || 24) *
    Number(cfg.minutesInHour || 60) *
    Number(cfg.secondsInMinute || 60)
  );
}
function addCalendarDays(timestamp, days){
  const sc = getSimpleCalendar();
  if (!sc || !timestamp) return 0;
  try{ return Number(sc.api.timestampPlusInterval(timestamp, {day:Number(days) || 0}) || 0); }
  catch{ return timestamp + calendarDaySeconds() * (Number(days) || 0); }
}
function isCalendarPrimaryGM(){
  if (!game.user?.isGM) return false;
  const sc = getSimpleCalendar();
  try{
    if (typeof sc?.api?.isPrimaryGM === "function") return !!sc.api.isPrimaryGM();
  }catch{}
  return game.users?.activeGM?.id ? game.users.activeGM.id === game.user.id : true;
}
function endOfCalendarDay(date = calendarDate()){
  const start = calendarDayStart(date);
  return start ? start + calendarDaySeconds() - 1 : 0;
}
async function poolEntryToDocument(entry){
  if (!entry) return null;
  if (entry.uuid){
    const doc = await byUUID(entry.uuid);
    if (doc) return doc;
  }
  return entry.name ? findItemAnywhere(entry.name) : null;
}
async function rollTableForVendit(table){
  let working = table;
  try{
    working = await table.clone({}, {save:false});
    for (const result of working.results || []) result.updateSource({drawn:false});
  }catch{}
  const rolled = await working.roll({recursive:true});
  return {table:working, rolled};
}
async function previewRollTable(ref){
  const tables = await findRollTables(ref);
  if (!tables.length) return {count:0, table:null, rolled:null};
  const source = randomFrom(tables);
  const {table, rolled} = await rollTableForVendit(source);
  if (rolled?.results?.length && typeof table.toMessage === "function") await table.toMessage(rolled.results, {roll:rolled.roll});
  return {count:tables.length, table, rolled};
}
async function drawItemFromTable(ref, depth=0){
  if (!ref || depth > 4) return null;
  const tables = await findRollTables(ref);
  if (!tables.length) return null;
  for (const table of shuffle(tables)){
    try{
      // Roll a reset clone so Vendit neither exhausts nor alters the GM's source table.
      const {rolled} = await rollTableForVendit(table);
      for (const result of shuffle(rolled?.results || [])){
        const doc = await resolveTableResultDocument(result);
        if (doc?.documentName === "Item") return doc;
        if (doc?.documentName === "RollTable"){
          const nested = await drawItemFromTable(doc.uuid, depth + 1);
          if (nested) return nested;
        }
      }
    }catch(error){
      console.warn(`Vendit | RollTable failed: ${table.name}`, error);
    }
  }
  return null;
}
async function chooseSourceDocument(shop, sourceKind="stock", defaults={}){
  const dynamic = shop.dynamic || defaultDynamicSettings();
  const mode = sourceKind === "sale" ? dynamic.saleSource : dynamic.stockSource;
  const tableRef = sourceKind === "sale"
    ? (dynamic.saleTable || shop.rollTable || defaults.rollTable || "")
    : (dynamic.stockTable || shop.rollTable || defaults.rollTable || "");
  const packRef = sourceKind === "sale"
    ? (dynamic.salePack || dynamic.stockPack || shop.packKey || defaults.packKey || "")
    : (dynamic.stockPack || shop.packKey || defaults.packKey || "");
  const pool = sourceKind === "sale" ? dynamic.salePool : dynamic.stockPool;
  if (mode === "pool"){
    for (const entry of shuffle(pool || [])){
      const doc = await poolEntryToDocument(entry);
      if (doc) return doc;
    }
    return null;
  }
  if (mode === "pack") return drawItemFromPack(packRef);
  return drawItemFromTable(tableRef);
}
function buildDynamicItem(doc, dynamic, {saleManaged=false}={}){
  const basePrice = getItemMarketPrice(doc);
  const factor = weightedPriceFactor();
  const qty = randomInt(dynamic.qtyMin, dynamic.qtyMax);
  const price = priceFromFactor(basePrice, factor);
  return {
    uuid:doc.uuid,
    name:doc.name,
    img:doc.img,
    basePrice,
    regularPrice:price,
    price,
    priceFactor:factor,
    qty,
    infinite:false,
    dynamicManaged:true,
    saleManaged:!!saleManaged,
    saleUntil:0,
    saleFactor:0
  };
}
function clearExpiredSale(item, now){
  if (!item?.saleUntil || Number(item.saleUntil) > Number(now || 0)) return false;
  item.price = Math.max(0, Number(item.regularPrice ?? item.basePrice ?? item.price ?? 0));
  item.saleUntil = 0;
  item.saleFactor = 0;
  return true;
}
function applyRegularDynamicPrice(item){
  const factor = weightedPriceFactor();
  const basePrice = Math.max(0, Number(item.basePrice ?? item.price ?? 0));
  const price = priceFromFactor(basePrice, factor);
  item.priceFactor = factor;
  item.regularPrice = price;
  if (!item.saleUntil) item.price = price;
}
function findShopItem(shop, doc){
  const uuid = String(doc?.uuid || "");
  const name = String(doc?.name || "").toLowerCase();
  return (shop.items || []).find(item =>
    (uuid && String(item.uuid || "") === uuid) ||
    (name && String(item.name || "").toLowerCase() === name)
  );
}
async function fillDynamicStock(shop, {replace=false, defaults={}}={}){
  const dynamic = normalizeDynamicBounds(shop.dynamic || (shop.dynamic = defaultDynamicSettings()));
  shop.items ||= [];
  if (replace) shop.items = shop.items.filter(item => !item.dynamicManaged);

  const target = randomInt(dynamic.minItems, dynamic.maxItems);
  let managed = shop.items.filter(item => item.dynamicManaged);
  if (managed.length > target){
    const removable = shuffle(managed).sort((a,b) => Number(a.qty || 0) - Number(b.qty || 0));
    const removeSet = new Set(removable.slice(0, managed.length - target));
    shop.items = shop.items.filter(item => !removeSet.has(item));
    managed = shop.items.filter(item => item.dynamicManaged);
  }

  const seen = new Set(shop.items.map(item => String(item.uuid || item.name || "").toLowerCase()));
  let attempts = 0;
  while (managed.length < target && attempts < 60){
    attempts++;
    const doc = await chooseSourceDocument(shop, "stock", defaults);
    if (!doc) break;
    const key = String(doc.uuid || doc.name || "").toLowerCase();
    if (seen.has(key)) continue;
    const item = buildDynamicItem(doc, dynamic);
    shop.items.push(item);
    managed.push(item);
    seen.add(key);
  }
  return managed.length;
}
function scheduleNextCycle(shop, now = calendarTimestamp()){
  const dynamic = normalizeDynamicBounds(shop.dynamic || (shop.dynamic = defaultDynamicSettings()));
  if (!now){ dynamic.nextCycle = 0; return 0; }
  const days = randomInt(dynamic.cycleDaysMin, dynamic.cycleDaysMax);
  dynamic.lastCycle = now;
  dynamic.nextCycle = addCalendarDays(now, days);
  return dynamic.nextCycle;
}
async function runNpcCycle(shop, now = calendarTimestamp(), {replace=false, defaults={}}={}){
  const dynamic = normalizeDynamicBounds(shop.dynamic || (shop.dynamic = defaultDynamicSettings()));
  shop.items ||= [];
  for (const item of shop.items){
    clearExpiredSale(item, now);
    if (!item.dynamicManaged || item.infinite) continue;

    if (dynamic.npcTraffic){
      const demand = Math.random();
      if (demand < 0.64 && Number(item.qty || 0) > 0){
        item.qty = Math.max(0, Number(item.qty || 0) - randomInt(1, Math.min(2, Math.max(1, Number(item.qty || 0)))));
      } else if (demand > 0.86){
        item.qty = Math.min(dynamic.qtyMax, Number(item.qty || 0) + randomInt(1, 2));
      }
    }
    if (!item.saleUntil) applyRegularDynamicPrice(item);
  }

  // Sold-out products usually disappear from a busy machine rather than living forever at 0 stock.
  shop.items = shop.items.filter(item => {
    if (!item.dynamicManaged || Number(item.qty || 0) > 0) return true;
    return Math.random() >= 0.70;
  });

  await fillDynamicStock(shop, {replace, defaults});
  scheduleNextCycle(shop, now);
  return shop;
}
function generateDailySaleSchedule(db, now, date){
  const globalDynamic = db.defaults.dynamic || defaultGlobalDynamic();
  const min = clampInt(globalDynamic.salePingsMin, 0, 48);
  const max = clampInt(globalDynamic.salePingsMax, min, 48);
  const count = randomInt(min, max);
  const start = calendarDayStart(date);
  const cfg = calendarTimeConfig();
  const hourSeconds = Number(cfg.minutesInHour || 60) * Number(cfg.secondsInMinute || 60);
  const latestHour = Math.max(0, Number(cfg.hoursInDay || 24) - 2);
  const earliestHour = Math.min(9, latestHour);
  const minutesInHour = Math.max(1, Number(cfg.minutesInHour || 60));
  const candidates = [];
  for (let hour = earliestHour; hour <= latestHour; hour++){
    // Quarter-hour slots in standard calendars; valid quarter-hour equivalents otherwise.
    const minutes = [...new Set([0, 1, 2, 3].map(part => Math.floor(part * minutesInHour / 4)))];
    for (const minute of minutes) candidates.push(start + hour * hourSeconds + minute * Number(cfg.secondsInMinute || 60));
  }
  const slotCount = Math.min(count, candidates.length);
  const slots = [];
  // Pick one random slot per equal portion of the advertising window. This
  // guarantees the requested count when enough slots exist, without duplicates
  // or the former two-hour exclusion silently reducing high counts.
  for (let i = 0; i < slotCount; i++){
    const first = Math.floor(i * candidates.length / slotCount);
    const last = Math.floor((i + 1) * candidates.length / slotCount) - 1;
    slots.push(candidates[randomInt(first, last)]);
  }
  db.runtime.saleDayKey = calendarDayKey(date);
  db.runtime.saleSchedule = slots.sort((a,b)=>a-b).map(ts => ({ts, done:false}));
  db.runtime.lastTimestamp = now;
}
function shopsEligibleForSceneSale(db, sceneId = activeSceneId()){
  // CitiNet advertising is tied to Foundry's globally activated Scene, not the
  // Scene a GM happens to be viewing on their own canvas. This prevents a GM
  // browsing or preparing another Scene from generating public chat pings for it.
  if (!sceneId) return [];
  return Object.values(db.vendits || {}).filter(shop => {
    const dynamic = shop.dynamic || {};
    if (!dynamic.saleEnabled) return false;
    if (!shop.sceneId || shop.sceneId !== sceneId) return false;
    if (!shop.tileUuid) return false; // CitiNet PING LOCATION requires a physical map target.

    if (dynamic.saleSource === "pool" && !(dynamic.salePool || []).length) return false;
    if (dynamic.saleSource === "pack" && !(dynamic.salePack || dynamic.stockPack || shop.packKey || db.defaults?.packKey)) return false;
    if (dynamic.saleSource === "table" && !(dynamic.saleTable || shop.rollTable || db.defaults?.rollTable)) return false;
    return true;
  });
}
async function activateSaleOnShop(shop, now = calendarTimestamp(), defaults={}){
  const dynamic = normalizeDynamicBounds(shop.dynamic || (shop.dynamic = defaultDynamicSettings()));
  const doc = await chooseSourceDocument(shop, "sale", defaults);
  if (!doc) return null;
  shop.items ||= [];
  let item = findShopItem(shop, doc);
  if (!item){
    item = buildDynamicItem(doc, dynamic, {saleManaged:true});
    shop.items.push(item);
  }
  const basePrice = Math.max(0, Number(item.basePrice ?? getItemMarketPrice(doc)));
  item.basePrice = basePrice;
  item.regularPrice = Math.max(0, Number(item.regularPrice ?? item.price ?? basePrice));
  const factor = weightedPriceFactor();
  item.saleFactor = factor;
  item.saleUntil = endOfCalendarDay();
  item.price = priceFromFactor(basePrice, factor);
  if (!item.infinite && Number(item.qty || 0) <= 0) item.qty = randomInt(dynamic.qtyMin, dynamic.qtyMax);
  return item;
}
function saleDirectionText(factor){
  if (factor < 100) return `${100-factor}% below market reference`;
  if (factor > 100) return `${factor-100}% Night City demand premium`;
  return "standard market reference";
}
async function postCitiNetSale(shop, item, {requireActiveScene=true, era2045=null}={}){
  const activeScene = activeSceneDocument();
  if (requireActiveScene && (!activeScene || shop?.sceneId !== activeScene.id)){
    console.debug(`Vendit | Suppressed flash price ping for non-active scene: ${shop?.sceneName || shop?.sceneId || "Unknown Scene"}`);
    return false;
  }
  const is2045 = era2045 == null ? !!(await loadAll()).era2045 : !!era2045;
  const networkName = is2045 ? "ZIGGURAT" : "CITINET";
  const speakerAlias = is2045 ? "Ziggurat // Vendit" : "CitiNet // Vendit";
  const cardBg = "#0F1519";
  const innerBg = is2045 ? "#1B1F21" : "#151B1F";
  const borderCol = is2045 ? "#888888" : "#00E2FF";
  const accentCol = is2045 ? "#E64539" : "#F8EC32";
  const bodyText = is2045 ? "#B4BABE" : "#E7EDEF";
  const mutedText = is2045 ? "#A6ADB1" : "#B8C3C8";
  const btnText = is2045 ? "#E64539" : "#F8EC32";
  const sceneName = activeScene?.name || shop.sceneName || "Night City";
  const content = `
  <div class="vendit-citinet-card" style="border:1px solid ${borderCol};border-left:3px solid ${accentCol};background:${cardBg};padding:10px;color:${bodyText};border-radius:2px;overflow:hidden;font-family:Arial,Helvetica,sans-serif">
    <div style="font-size:15px;line-height:1.15;font-weight:900;letter-spacing:.05em;color:${accentCol};text-transform:uppercase">${networkName} // VENDIT FLASH PRICE</div>
    <div style="font-size:11.5px;line-height:1.35;color:${mutedText};margin:4px 0 9px;overflow-wrap:anywhere">Sponsored local inventory packet — ${esc(sceneName)}</div>
    <div style="display:grid;grid-template-columns:44px minmax(0,1fr);gap:9px;align-items:center;background:${innerBg};padding:7px;border:1px solid ${is2045 ? '#3A4145' : '#34464E'};border-radius:2px">
      <img src="${esc(item.img || 'icons/svg/item-bag.svg')}" style="width:42px;height:42px;object-fit:cover;border:1px solid ${borderCol};border-radius:2px;background:#0B1013">
      <div style="min-width:0;line-height:1.35;overflow-wrap:anywhere;word-break:normal;color:${bodyText}">
        <div><b style="color:${is2045 ? '#E7EDEF' : '#FFFFFF'}">${esc(shop.name)}</b> just repriced <b style="color:${is2045 ? '#E7EDEF' : '#FFFFFF'}">${esc(item.name)}</b>.</div>
        <div style="font-size:18px;font-weight:900;color:${accentCol};margin-top:2px">${Number(item.price || 0)} eb</div>
        <div style="font-size:11px;color:${mutedText};margin-top:2px">${esc(saleDirectionText(Number(item.saleFactor || 100)))}. Valid until the calendar day rolls over or stock zeroes out.</div>
      </div>
    </div>
    <button type="button" data-vendit-ping="${esc(shop.id)}" style="display:block;width:100%;max-width:none;margin:9px 0 0;background:${innerBg};color:${btnText};border:1px solid ${borderCol};border-left:2px solid ${accentCol};border-radius:2px;padding:7px 9px;font-weight:800;letter-spacing:.06em;text-transform:uppercase;cursor:pointer;line-height:1.2"><i class="fas fa-location-dot"></i> PING LOCATION</button>
  </div>`;
  await ChatMessage.create({
    content,
    speaker:ChatMessage.getSpeaker({alias:speakerAlias})
  });
  return true;
}
async function fireRandomSceneSale(db, now = calendarTimestamp()){
  const sceneId = activeSceneId();
  if (!sceneId) return false;
  const eligible = shopsEligibleForSceneSale(db, sceneId);
  if (!eligible.length) return false;

  // Re-check after source resolution begins so a Scene activation change cannot
  // leak a notification from the Scene that just became inactive.
  const shop = eligible[randomInt(0, eligible.length - 1)];
  if (activeSceneId() !== sceneId || shop.sceneId !== sceneId) return false;
  const item = await activateSaleOnShop(shop, now, db.defaults);
  if (!item) return false;
  if (activeSceneId() !== sceneId) return false;
  return postCitiNetSale(shop, item, {requireActiveScene:true, era2045:!!db.era2045});
}
async function processCalendarTick({allowSalePing=true, forceStock=false}={}){
  if (calendarProcessing || !isCalendarPrimaryGM()) return false;
  const sc = getSimpleCalendar();
  if (!sc) return false;
  calendarProcessing = true;
  try{
    const now = calendarTimestamp();
    const date = calendarDate();
    if (!now || !date) return false;
    const db = await loadAll();
    let changed = false;

    for (const shop of Object.values(db.vendits || {})){
      const dynamic = shop.dynamic || defaultDynamicSettings();
      for (const item of shop.items || []) changed = clearExpiredSale(item, now) || changed;
      if (!dynamic.enabled) continue;
      normalizeDynamicBounds(dynamic);
      if (!dynamic.nextCycle){
        await fillDynamicStock(shop, {replace:false, defaults:db.defaults});
        scheduleNextCycle(shop, now);
        changed = true;
        continue;
      }
      let loops = 0;
      const forceThisShop = !!forceStock;
      while ((forceThisShop || now >= Number(dynamic.nextCycle || 0)) && loops < 20){
        loops++;
        await runNpcCycle(shop, forceThisShop ? now : Number(dynamic.nextCycle || now), {replace:false, defaults:db.defaults});
        changed = true;
        if (forceThisShop) break;
      }
    }

    if (db.runtime.saleDayKey !== calendarDayKey(date)){
      generateDailySaleSchedule(db, now, date);
      changed = true;
    }

    if (allowSalePing){
      const due = (db.runtime.saleSchedule || []).filter(entry => !entry.done && Number(entry.ts || 0) <= now);
      if (due.length){
        // Collapse multiple skipped alarms into one CitiNet message so a long time jump never chat-spams.
        for (const entry of due) entry.done = true;
        await fireRandomSceneSale(db, now);
        changed = true;
      }
    }
    db.runtime.lastTimestamp = now;
    if (changed) await saveAll(db);
    return changed;
  }catch(error){
    console.error("Vendit | Calendar processing failed", error);
    return false;
  }finally{
    calendarProcessing = false;
  }
}
function getTileDocument(tileLike){
  if (!tileLike) return null;
  if (tileLike.documentName === "Tile") return tileLike;
  if (tileLike.document?.documentName === "Tile") return tileLike.document;
  if (tileLike.object?.document?.documentName === "Tile") return tileLike.object.document;
  return null;
}
function venditIdFromTile(tileLike){
  const tile = getTileDocument(tileLike);
  if (!tile) return null;
  return tile.getFlag?.(MODULE_ID, "venditId") || tile.flags?.[MODULE_ID]?.venditId || null;
}
function getTokenObject(tokenLike){
  if (!tokenLike) return null;
  if (Array.isArray(tokenLike)){
    for (const entry of tokenLike){
      const token = getTokenObject(entry);
      if (token) return token;
    }
    return null;
  }
  if (tokenLike.document?.documentName === "Token") return tokenLike;
  if (tokenLike.documentName === "Token") return tokenLike.object || canvas?.tokens?.get?.(tokenLike.id) || null;
  if (tokenLike.object?.document?.documentName === "Token") return tokenLike.object;
  if (tokenLike.actor && tokenLike.center && tokenLike.document) return tokenLike;
  return null;
}
function findContextTile(input, depth=0){
  if (depth > 8 || input == null) return null;
  const direct = getTileDocument(input);
  if (direct) return direct;
  if (Array.isArray(input)){
    for (const entry of input){
      const tile = findContextTile(entry, depth + 1);
      if (tile) return tile;
    }
    return null;
  }
  if (typeof input === "object"){
    for (const key of ["tile", "triggeringTile", "origin", "context", "args"]){
      if (input[key] == null) continue;
      const tile = findContextTile(input[key], depth + 1);
      if (tile) return tile;
    }
  }
  return null;
}
function findContextToken(input, depth=0){
  if (depth > 8 || input == null) return null;
  const direct = getTokenObject(input);
  if (direct) return direct;
  if (Array.isArray(input)){
    for (const entry of input){
      const token = findContextToken(entry, depth + 1);
      if (token) return token;
    }
    return null;
  }
  if (typeof input === "object"){
    for (const key of ["token", "tokens", "triggeringToken", "origin", "context", "args"]){
      if (input[key] == null) continue;
      const token = findContextToken(input[key], depth + 1);
      if (token) return token;
    }
  }
  return null;
}
function tileCenterPoint(tileLike){
  const tile = getTileDocument(tileLike);
  if (!tile) return null;
  const object = tile.object;
  if (object?.center && Number.isFinite(object.center.x) && Number.isFinite(object.center.y)) return {x:object.center.x, y:object.center.y};
  return {x:Number(tile.x || 0) + Number(tile.width || 0) / 2, y:Number(tile.y || 0) + Number(tile.height || 0) / 2};
}
function tokenCenterPoint(tokenLike){
  const token = getTokenObject(tokenLike);
  if (!token) return null;
  if (token.center && Number.isFinite(token.center.x) && Number.isFinite(token.center.y)) return {x:token.center.x, y:token.center.y};
  const doc = token.document;
  const size = Number(canvas?.grid?.size || canvas?.scene?.grid?.size || 100);
  return {
    x:Number(doc?.x || 0) + (Number(doc?.width || 1) * size) / 2,
    y:Number(doc?.y || 0) + (Number(doc?.height || 1) * size) / 2
  };
}
function gridSpacesBetweenPoints(from, to){
  if (!from || !to) return Infinity;
  try{
    if (!canvas?.grid?.isGridless){
      const result = canvas?.grid?.measurePath?.([from, to]);
      const waypoint = result?.waypoints?.[result.waypoints.length - 1];
      const spaces = Number(waypoint?.spaces ?? result?.spaces);
      if (Number.isFinite(spaces)) return spaces;
    }
  }catch(error){ console.debug("Vendit | Grid measurement fallback", error); }
  const size = Number(canvas?.grid?.size || canvas?.scene?.grid?.size || 100);
  return Math.hypot(Number(to.x)-Number(from.x), Number(to.y)-Number(from.y)) / Math.max(1, size);
}
function tokenForBuyer(buyer, preferredToken=null){
  const preferred = getTokenObject(preferredToken);
  if (preferred?.actor && (!buyer || preferred.actor.id === buyer.id)) return preferred;
  const controlled = (canvas?.tokens?.controlled || []).find(token => token.actor?.id === buyer?.id);
  if (controlled) return controlled;
  return (canvas?.tokens?.placeables || []).find(token => token.actor?.id === buyer?.id) || null;
}
async function resolveInteractionTile(shop, preferredTile=null){
  const direct = getTileDocument(preferredTile);
  if (direct) return direct;
  if (!shop?.tileUuid) return null;
  try{
    const doc = await fromUuid(shop.tileUuid);
    return getTileDocument(doc);
  }catch(error){
    console.warn("Vendit | Could not resolve bound Tile for interaction", error);
    return null;
  }
}
async function validateVenditProximity(shop, buyer, {tile=null, token=null, rangeSquares=2}={}){
  if (game.user?.isGM) return {ok:true};
  const targetTile = await resolveInteractionTile(shop, tile);
  if (!targetTile) return {ok:true}; // Legacy unbound ID-only Vendits retain their old behavior.
  if (targetTile.parent?.id && currentSceneId() !== targetTile.parent.id){
    return {ok:false, message:"This Vendit is on another Scene."};
  }
  const buyerToken = tokenForBuyer(buyer, token);
  if (!buyerToken) return {ok:false, message:"Select or place your character token near the Vendit first."};
  const spaces = gridSpacesBetweenPoints(tokenCenterPoint(buyerToken), tileCenterPoint(targetTile));
  const allowed = Math.max(0, Number(rangeSquares || 0));
  if (spaces > allowed){
    return {ok:false, spaces, message:`Vendit is out of interaction range. Move within ${allowed} grid space${allowed===1?"":"s"} of the machine.`};
  }
  return {ok:true, spaces, tile:targetTile, token:buyerToken};
}
async function pingVenditLocation(venditId){
  const db = await loadAll();
  const shop = db.vendits?.[venditId];
  if (!shop) return ui.notifications.warn("That Vendit is no longer available.");
  const tile = await resolveInteractionTile(shop);
  if (!tile) return ui.notifications.warn("This Vendit has no bound map location to ping.");
  const tileSceneId = tile.parent?.id || shop.sceneId || "";
  if (!game.user?.isGM && tileSceneId && activeSceneId() && tileSceneId !== activeSceneId()){
    return ui.notifications.warn("That Vendit is not on the active Scene.");
  }
  if (tileSceneId && currentSceneId() !== tileSceneId){
    return ui.notifications.warn("View the Vendit's Scene to locate it on the map.");
  }
  const rawCenter = tileCenterPoint(tile);
  if (!rawCenter || !Number.isFinite(rawCenter.x) || !Number.isFinite(rawCenter.y)){
    return ui.notifications.warn("Vendit location could not be resolved.");
  }
  const point = {x: Number(rawCenter.x), y: Number(rawCenter.y)};
  const pingColor = db.era2045 ? "#E64539" : "#00E2FF";
  try{ await canvas?.animatePan?.({x:point.x, y:point.y, duration:450}); }catch{}
  let pinged = false;
  try{
    if (typeof canvas?.ping === "function"){
      const pulseStyle = CONFIG?.Canvas?.pings?.types?.PULSE;
      await canvas.ping(point, pulseStyle ? {style: pulseStyle, color: pingColor} : {color: pingColor});
      pinged = true;
    }
  }catch(error){ console.warn("Vendit | canvas.ping failed; attempting local ping", error); }
  if (!pinged){
    try{
      if (typeof canvas?.controls?.drawPing === "function"){
        await canvas.controls.drawPing(point, {color: pingColor, style: CONFIG?.Canvas?.pings?.types?.PULSE});
        pinged = true;
      }
    }catch(error){ console.warn("Vendit | Local drawPing fallback failed", error); }
  }
  if (!pinged) ui.notifications.info(`Centered view on ${shop.name}.`);
  return true;
}
function selectedTileDocuments(){
  return (canvas?.tiles?.controlled || []).map(tile => getTileDocument(tile)).filter(Boolean);
}
async function clearBoundTileFlag(shop){
  if (!shop?.tileUuid) return false;
  try{
    const tile = await fromUuid(shop.tileUuid);
    if (tile?.documentName === "Tile" && venditIdFromTile(tile) === shop.id){
      await tile.unsetFlag(MODULE_ID, "venditId");
    }
  }catch(error){ console.warn("Vendit | Could not clear previous Tile binding", error); }
  shop.tileUuid = "";
  return true;
}
async function bindVenditToTile(shop, tileDoc, db=null){
  const tile = getTileDocument(tileDoc);
  if (!tile) throw new Error("No Tile selected.");

  // A Vendit owns one direct Tile binding. Rebinding cleans the old flag so no ghost Tile remains.
  if (shop.tileUuid && shop.tileUuid !== tile.uuid) await clearBoundTileFlag(shop);

  // If this Tile previously belonged to another Vendit, detach that stale reverse link too.
  const previousId = venditIdFromTile(tile);
  if (previousId && previousId !== shop.id && db?.vendits?.[previousId]){
    const previous = db.vendits[previousId];
    if (previous.tileUuid === tile.uuid) previous.tileUuid = "";
  }

  shop.sceneOnly = true;
  shop.sceneId = tile.parent?.id || currentSceneId();
  shop.sceneName = tile.parent?.name || currentSceneName();
  shop.tileUuid = tile.uuid;
  await tile.setFlag(MODULE_ID, "venditId", shop.id);
  return shop;
}
async function deleteVendit(db, id){
  const shop = db.vendits?.[id];
  if (!shop) return false;
  await clearBoundTileFlag(shop);
  if (db.defaults?.dynamic?.autoTileTemplateId === id) db.defaults.dynamic.autoTileTemplateId = "";
  delete db.vendits[id];
  await saveAll(db);
  return true;
}
function tileMatchesAutoKeywords(tile, keywords){
  const doc = getTileDocument(tile);
  if (!doc) return false;
  const haystack = [doc.name, doc.texture?.src, doc.img].filter(Boolean).join(" ").toLowerCase();
  return String(keywords || "").split(",").map(k => k.trim().toLowerCase()).filter(Boolean).some(k => haystack.includes(k));
}
async function createDynamicVenditForTile(tileDoc){
  if (!game.user?.isGM) return null;
  const tile = getTileDocument(tileDoc);
  if (!tile || venditIdFromTile(tile)) return null;
  const db = await loadAll();
  const globalDynamic = db.defaults.dynamic || defaultGlobalDynamic();
  if (!globalDynamic.autoTiles || !tileMatchesAutoKeywords(tile, globalDynamic.autoTileKeywords)) return null;

  const template = db.vendits?.[globalDynamic.autoTileTemplateId] || null;
  const id = `V-${makeId()}`;
  const scene = tile.parent;
  const shop = template ? foundry.utils.deepClone(template) : {
    id,
    name:"Vendit",
    sceneOnly:true,
    sceneId:scene?.id || currentSceneId(),
    sceneName:scene?.name || currentSceneName(),
    packKey:db.defaults.packKey || "",
    rollTable:db.defaults.rollTable || "",
    items:[],
    dynamic:defaultDynamicSettings()
  };
  shop.id = id;
  shop.name = tile.name?.trim() || `${template?.name || "Vendit"} — ${scene?.name || "Night City"}`;
  shop.sceneOnly = true;
  shop.sceneId = scene?.id || currentSceneId();
  shop.sceneName = scene?.name || currentSceneName();
  shop.tileUuid = tile.uuid;
  // Auto-Tile templates copy configuration/pools, never the template machine's live inventory.
  shop.items = [];
  shop.dynamic = foundry.utils.mergeObject(defaultDynamicSettings(), shop.dynamic || {}, {inplace:false});
  shop.dynamic.enabled = true;
  // A cloned template starts a new machine lifecycle instead of inheriting its timer history.
  shop.dynamic.nextCycle = 0;
  shop.dynamic.lastCycle = 0;
  if (!shop.dynamic.stockTable) shop.dynamic.stockTable = shop.rollTable || db.defaults.rollTable || "";
  await fillDynamicStock(shop, {replace:true, defaults:db.defaults});
  scheduleNextCycle(shop, calendarTimestamp());
  db.vendits[id] = shop;
  try{
    await saveAll(db);
    await tile.setFlag(MODULE_ID, "venditId", id);
  }catch(error){
    // Avoid leaving a half-created shop or Tile flag if either persistence step fails.
    delete db.vendits[id];
    try{ await saveAll(db); }catch{}
    try{ if (venditIdFromTile(tile) === id) await tile.unsetFlag(MODULE_ID, "venditId"); }catch{}
    throw error;
  }
  ui.notifications.info(`Created dynamic Vendit: ${shop.name}`);
  return shop;
}
function bindAutoTileHook(){
  if (tileHookBound) return;
  Hooks.on("createTile", async (tile, options, userId) => {
    if (userId !== game.user?.id || !game.user?.isGM) return;
    try{ await createDynamicVenditForTile(tile); }
    catch(error){ console.error("Vendit | Auto Tile creation failed", error); }
  });
  tileHookBound = true;
}
function bindCalendarHooks(){
  if (calendarHookBound) return;
  const bind = () => {
    const sc = getSimpleCalendar();
    if (!sc) return false;
    const hookName = sc.Hooks?.DateTimeChange || "simple-calendar-date-time-change";
    Hooks.on(hookName, () => processCalendarTick({allowSalePing:true}));
    calendarHookBound = true;
    processCalendarTick({allowSalePing:false});
    return true;
  };
  if (bind()) return;
  Hooks.on("simple-calendar-ready", bind);
}
function bindCitiNetButtons(){
  if (globalThis.__venditPingHookBound === MODULE_VERSION) return;
  const triggerPing = (event, button) => {
    event.preventDefault();
    event.stopPropagation();
    const id = button.getAttribute("data-vendit-ping") || button.getAttribute("data-vendit-open");
    if (id) void pingVenditLocation(id);
  };
  const chatRenderHook = Number(game.release?.generation ?? 12) >= 13 ? "renderChatMessageHTML" : "renderChatMessage";
  Hooks.on(chatRenderHook, (_message, html) => {
    const root = html?.[0] ?? html;
    if (!root?.querySelectorAll) return;
    for (const btn of root.querySelectorAll("[data-vendit-ping], [data-vendit-open]")){
      if (btn.dataset.venditPingBound === "1") continue;
      btn.dataset.venditPingBound = "1";
      btn.addEventListener("click", (event) => triggerPing(event, btn));
    }
  });
  document.addEventListener("click", (event) => {
    const button = event.target?.closest?.("[data-vendit-ping], [data-vendit-open]");
    if (!button || button.dataset.venditPingBound === "1") return;
    triggerPing(event, button);
  }, true);
  globalThis.__venditPingHookBound = MODULE_VERSION;
}
async function addDocumentToPool(pool, doc){
  if (!doc || doc.documentName !== "Item") return false;
  if (pool.some(entry => entry.uuid === doc.uuid)) return false;
  pool.push({uuid:doc.uuid, name:doc.name, img:doc.img});
  return true;
}
async function openDynamicConfig(venditId, externalDB=null){
  const bodyId = `vendit-dynamic-${makeId()}`;
  const db = externalDB || await loadAll();
  const shop = db.vendits?.[venditId];
  if (!shop) return ui.notifications.warn(`Vendit not found: ${venditId}`);
  shop.dynamic = foundry.utils.mergeObject(defaultDynamicSettings(), shop.dynamic || {}, {inplace:false});
  const dynamic = shop.dynamic;
  const accent = db.era2045 ? "#E64539" : "#00FFF7";
  const style = document.createElement("style"); style.textContent = makeCSS(bodyId, accent);
  const scReady = !!getSimpleCalendar();
  const isTemplate = () => db.defaults?.dynamic?.autoTileTemplateId === shop.id;

  const renderPool = (pool, kind) => (pool || []).length ? pool.map((entry, index) => `
    <div class="card" data-pool-kind="${kind}" data-pool-index="${index}">
      <div class="item-row">
        <div class="item-left"><img class="thumb" src="${esc(entry.img || 'icons/svg/item-bag.svg')}"><div class="item-copy"><div class="name" title="${esc(entry.name)}">${esc(entry.name)}</div></div></div>
        <button class="btn icon-btn danger" data-pool-remove="${kind}:${index}" title="Remove"><i class="fas fa-times"></i></button>
      </div>
    </div>`).join("") : `<div class="muted">No curated items yet.</div>`;

  const templateLabel = isTemplate() ? "Clear Auto-Tile Template" : "Set as Auto-Tile Template";
  const templateIcon = isTemplate() ? "fa-unlink" : "fa-clone";
  const content = `
  <div id="${bodyId}">
    <div class="wrap">
      <div class="status-strip"><b>VENDIT DYNAMIC CONTROL</b><span>${scReady ? "Simple Calendar linked" : "Simple Calendar waiting"}</span></div>
      <div>
        <div class="title">${esc(shop.name)}</div>
        <div class="muted">Dynamic stock, background demand, Tile binding, and CitiNet sale eligibility.</div>
      </div>
      <label class="inline"><input type="checkbox" class="d-enabled" ${dynamic.enabled ? "checked" : ""}> <b>Enable dynamic stock and background traffic</b></label>

      <div class="card feature">
        <div class="section-title">Stock Generator</div>
        <div class="source-grid">
          <label>Source<select class="d-stock-source"><option value="table" ${dynamic.stockSource === "table" ? "selected" : ""}>RollTable</option><option value="pack" ${dynamic.stockSource === "pack" ? "selected" : ""}>Compendium Pack</option><option value="pool" ${dynamic.stockSource === "pool" ? "selected" : ""}>Curated List</option></select></label>
          <label>Stock RollTable(s)<input type="text" class="d-stock-table" value="${esc(dynamic.stockTable || shop.rollTable || db.defaults.rollTable || "")}" placeholder="Drag RollTable here or enter UUID / name / pack::name"></label>
        </div>
        <label style="margin-top:8px">Stock Compendium Pack Key(s)<input type="text" class="d-stock-pack" value="${esc(dynamic.stockPack || shop.packKey || db.defaults.packKey || "")}" placeholder="Drag Item Compendium Pack here or enter package.pack"></label>
        <div class="muted" style="margin-top:5px">Blank fields inherit the Vendit override, then the global defaults from Vendit Options.</div>
        <div class="field-grid" style="margin-top:9px">
          <label>Products Min<input type="number" class="d-min-items" min="1" max="50" value="${dynamic.minItems}"></label>
          <label>Products Max<input type="number" class="d-max-items" min="1" max="50" value="${dynamic.maxItems}"></label>
          <label>Qty Min<input type="number" class="d-qty-min" min="0" max="999" value="${dynamic.qtyMin}"></label>
          <label>Qty Max<input type="number" class="d-qty-max" min="0" max="999" value="${dynamic.qtyMax}"></label>
          <label>Cycle Min Days<input type="number" class="d-cycle-min" min="1" max="365" value="${dynamic.cycleDaysMin}"></label>
          <label>Cycle Max Days<input type="number" class="d-cycle-max" min="1" max="365" value="${dynamic.cycleDaysMax}"></label>
        </div>
        <label class="inline" style="margin-top:9px"><input type="checkbox" class="d-traffic" ${dynamic.npcTraffic ? "checked" : ""}> Simulate NPC purchases and occasional restocking each cycle</label>
        <div class="row" style="margin-top:9px;align-items:flex-start"><div class="v-search-wrap"><input type="text" class="stock-search" autocomplete="off" placeholder="Search item for curated stock list…"><div class="v-search-results" data-stock-search-results hidden></div></div><button class="btn" data-stock-add>Add</button></div>
        <div class="drop" data-stock-drop style="margin-top:8px">Drag Item documents here for the stock list</div>
        <div class="list" data-stock-pool style="margin-top:8px">${renderPool(dynamic.stockPool, "stock")}</div>
      </div>

      <div class="card feature">
        <div class="section-title">CitiNet Flash Pricing</div>
        <label class="inline"><input type="checkbox" class="d-sale-enabled" ${dynamic.saleEnabled ? "checked" : ""}> Allow this Vendit to be selected for active-scene CitiNet price pings</label>
        <div class="source-grid" style="margin-top:9px">
          <label>Eligible Source<select class="d-sale-source"><option value="table" ${dynamic.saleSource === "table" ? "selected" : ""}>RollTable</option><option value="pack" ${dynamic.saleSource === "pack" ? "selected" : ""}>Compendium Pack</option><option value="pool" ${dynamic.saleSource === "pool" ? "selected" : ""}>Curated List</option></select></label>
          <label>Sale RollTable(s)<input type="text" class="d-sale-table" value="${esc(dynamic.saleTable || shop.rollTable || db.defaults.rollTable || "")}" placeholder="Drag RollTable here or enter UUID / name / pack::name"></label>
        </div>
        <label style="margin-top:8px">Sale Compendium Pack Key(s)<input type="text" class="d-sale-pack" value="${esc(dynamic.salePack || dynamic.stockPack || shop.packKey || db.defaults.packKey || "")}" placeholder="Drag Item Compendium Pack here or enter package.pack"></label>
        <div class="muted" style="margin-top:5px">Pricing remains weighted exactly as before: 100% most common, 101–115% common demand pricing, and 75–99% deliberately rare.</div>
        <div class="row" style="margin-top:9px;align-items:flex-start"><div class="v-search-wrap"><input type="text" class="sale-search" autocomplete="off" placeholder="Search item for curated sale list…"><div class="v-search-results" data-sale-search-results hidden></div></div><button class="btn" data-sale-add>Add</button></div>
        <div class="drop" data-sale-drop style="margin-top:8px">Drag Item documents here for the sale list</div>
        <div class="list" data-sale-pool style="margin-top:8px">${renderPool(dynamic.salePool, "sale")}</div>
      </div>

      <div class="action-grid">
        <button class="btn" data-generate><i class="fas fa-random"></i> Generate 3–6 Now</button>
        <button class="btn" data-cycle><i class="fas fa-people-arrows"></i> Run NPC Cycle</button>
        <button class="btn" data-sale-test><i class="fas fa-broadcast-tower"></i> Test CitiNet Ping</button>
        <button class="btn" data-bind-tile><i class="fas fa-link"></i> Bind Selected Tile</button>
        <button class="btn danger" data-clear-tile ${shop.tileUuid ? "" : "disabled"}><i class="fas fa-unlink"></i> Clear Bound Tile</button>
        <button class="btn secondary" data-template><i class="fas ${templateIcon}"></i> <span>${templateLabel}</span></button>
      </div>
      <div class="status-strip"><span data-dyn-tile-status>Bound Tile: <b>${esc(shop.tileUuid || "None")}</b></span><span class="template-status">Auto-Tile Template: <b>${isTemplate() ? "YES" : "NO"}</b></span></div>
      <div class="muted">An Auto-Tile Template is a configuration blueprint only. New matching Tiles get a unique Vendit ID and freshly generated stock; the template machine's live inventory is not copied.</div>
    </div>
  </div>`;

  function readForm(root){
    dynamic.enabled = root.querySelector(".d-enabled").checked;
    dynamic.stockSource = root.querySelector(".d-stock-source").value;
    dynamic.stockTable = root.querySelector(".d-stock-table").value.trim();
    dynamic.stockPack = root.querySelector(".d-stock-pack").value.trim();
    dynamic.minItems = Number(root.querySelector(".d-min-items").value);
    dynamic.maxItems = Number(root.querySelector(".d-max-items").value);
    dynamic.qtyMin = Number(root.querySelector(".d-qty-min").value);
    dynamic.qtyMax = Number(root.querySelector(".d-qty-max").value);
    dynamic.cycleDaysMin = Number(root.querySelector(".d-cycle-min").value);
    dynamic.cycleDaysMax = Number(root.querySelector(".d-cycle-max").value);
    dynamic.npcTraffic = root.querySelector(".d-traffic").checked;
    dynamic.saleEnabled = root.querySelector(".d-sale-enabled").checked;
    dynamic.saleSource = root.querySelector(".d-sale-source").value;
    dynamic.saleTable = root.querySelector(".d-sale-table").value.trim();
    dynamic.salePack = root.querySelector(".d-sale-pack").value.trim();
    normalizeDynamicBounds(dynamic);
    shop.dynamic = dynamic;
  }
  async function persist(root){
    readForm(root);
    db.vendits[shop.id] = shop;
    await saveAll(db);
  }

  openVenditDialog({
    title: `Dynamic Vendit — ${shop.name}`,
    content,
    bodyId,
    accent,
    style,
    resizable: true,
    onSave: async (root) => persist(root),
    onRender: async (root, app) => {
      const stockPoolEl = root.querySelector("[data-stock-pool]");
      const salePoolEl = root.querySelector("[data-sale-pool]");
      const stockSearchInput = root.querySelector(".stock-search");
      const saleSearchInput = root.querySelector(".sale-search");
      const stockSearchResults = root.querySelector("[data-stock-search-results]");
      const saleSearchResults = root.querySelector("[data-sale-search-results]");
      const dynTileStatus = root.querySelector("[data-dyn-tile-status]");
      const clearTileBtn = root.querySelector("[data-clear-tile]");
      const dynSearchIndex = [];

      const refreshDynTileStatus = async () => {
        const info = await inspectVenditBoundTile(shop);
        if (clearTileBtn) clearTileBtn.disabled = !info.bound;
        if (!dynTileStatus) return;
        if (!info.bound) dynTileStatus.innerHTML = `Bound Tile: <b>None</b>`;
        else if (info.exists) dynTileStatus.innerHTML = `Bound Tile: <b>${esc(info.tileName)}</b> (${esc(info.sceneName)})`;
        else dynTileStatus.innerHTML = `Bound Tile: <b>${esc(info.uuid)}</b> <span class="badge missing">MISSING / DELETED</span>`;
      };
      refreshDynTileStatus();

      const seenUuid = new Set();
      const configuredPack = dynamic.stockPack || shop.packKey || db.defaults.packKey || "";
      const sourcePacks = configuredPack ? resolveItemPacks(configuredPack) : game.packs.filter(pack => pack.documentName === "Item");
      if (!configuredPack){
        for (const item of game.items){
          const name = item.name?.trim();
          if (!name || !item.uuid || seenUuid.has(item.uuid)) continue;
          seenUuid.add(item.uuid);
          const price = getItemMarketPrice(item);
          dynSearchIndex.push({uuid:item.uuid, name, img:item.img||"icons/svg/item-bag.svg", price, source:"World"});
        }
      }
      for (const pack of sourcePacks){
        try{
          const index = await pack.getIndex({fields:["name","img","system.price"]});
          for (const entry of index){
            const name = entry.name?.trim(); if (!name) continue;
            const uuid = `Compendium.${pack.collection}.Item.${entry._id}`;
            if (seenUuid.has(uuid)) continue;
            seenUuid.add(uuid);
            const price = Math.max(0, Number(entry.system?.price?.market ?? entry.system?.price ?? 0)|0);
            dynSearchIndex.push({uuid, name, img:entry.img||"icons/svg/item-bag.svg", price, source:pack.title||pack.collection});
          }
        }catch{}
      }
      dynSearchIndex.sort((a,b)=>a.name.localeCompare(b.name));

      const renderPoolSearchHits = (container, query, kind) => {
        const q = String(query || "").trim().toLowerCase();
        if (!q){ container.hidden = true; container.innerHTML = ""; return; }
        const allHits = dynSearchIndex
          .filter(e => e.name.toLowerCase().includes(q) || e.source.toLowerCase().includes(q))
          .sort((a,b) => (a.name.toLowerCase().startsWith(q)?0:1) - (b.name.toLowerCase().startsWith(q)?0:1) || a.name.localeCompare(b.name));
        const hits = allHits.slice(0, 80);
        if (!hits.length){ container.innerHTML = `<div class="muted" style="padding:6px">No matching Items.</div>`; container.hidden = false; return; }
        container.innerHTML = `<div class="v-search-count">Showing ${hits.length} of ${allHits.length} matches</div>` + hits.map(e =>
          `<button type="button" class="v-search-hit" data-pool-hit-kind="${kind}" data-pool-hit-uuid="${esc(e.uuid)}"><img src="${esc(e.img)}"><span class="hit-name">${esc(e.name)}</span><span class="hit-price">${e.price|0} eb</span><span class="src">${esc(e.source)}</span></button>`
        ).join("");
        container.hidden = false;
      };
      stockSearchInput?.addEventListener("input", () => renderPoolSearchHits(stockSearchResults, stockSearchInput.value, "stock"));
      stockSearchInput?.addEventListener("focus", () => renderPoolSearchHits(stockSearchResults, stockSearchInput.value, "stock"));
      saleSearchInput?.addEventListener("input", () => renderPoolSearchHits(saleSearchResults, saleSearchInput.value, "sale"));
      saleSearchInput?.addEventListener("focus", () => renderPoolSearchHits(saleSearchResults, saleSearchInput.value, "sale"));
      root.addEventListener("keydown", e => { if (e.key === "Escape"){ stockSearchResults.hidden = true; saleSearchResults.hidden = true; } });
      root.addEventListener("click", e => { if (!e.target.closest(".v-search-wrap")){ stockSearchResults.hidden = true; saleSearchResults.hidden = true; } });

      const rerenderPools = () => {
        stockPoolEl.innerHTML = renderPool(dynamic.stockPool, "stock");
        salePoolEl.innerHTML = renderPool(dynamic.salePool, "sale");
        autosizeDialog(app, bodyId);
      };
      async function addByName(kind){
        const input = root.querySelector(kind === "stock" ? ".stock-search" : ".sale-search");
        const packRef = (kind === "sale" ? root.querySelector(".d-sale-pack")?.value.trim() : "") || root.querySelector(".d-stock-pack").value.trim() || shop.packKey || db.defaults.packKey;
        const doc = packRef ? await findItemByNameFromPack(packRef, input.value.trim()) : await findItemAnywhere(input.value.trim());
        if (!doc) return ui.notifications.warn(packRef ? `Item not found in the configured compendium pack(s): ${input.value.trim()}` : `Item not found: ${input.value.trim()}`);
        await addDocumentToPool(kind === "stock" ? dynamic.stockPool : dynamic.salePool, doc);
        input.value = "";
        rerenderPools();
        await persist(root);
      }
      async function handleDrop(event, kind){
        event.preventDefault(); event.currentTarget.classList.remove("drag");
        let data = null; try{ data = JSON.parse(event.dataTransfer.getData("text/plain")); }catch{}
        if (!data || data.type !== "Item") return;
        const uuid = data.uuid || (data.pack ? `${data.pack}.Item.${data.id}` : `Item.${data.id}`);
        const doc = await byUUID(uuid); if (!doc) return;
        await addDocumentToPool(kind === "stock" ? dynamic.stockPool : dynamic.salePool, doc);
        rerenderPools(); await persist(root);
      }
      bindSourceDropTarget(root.querySelector(".d-stock-table"), "table", () => persist(root));
      bindSourceDropTarget(root.querySelector(".d-stock-pack"), "pack", () => persist(root));
      bindSourceDropTarget(root.querySelector(".d-sale-table"), "table", () => persist(root));
      bindSourceDropTarget(root.querySelector(".d-sale-pack"), "pack", () => persist(root));
      for (const [selector, kind] of [["[data-stock-drop]","stock"],["[data-sale-drop]","sale"]]){
        const el = root.querySelector(selector);
        el.addEventListener("dragover", event => { event.preventDefault(); el.classList.add("drag"); });
        el.addEventListener("dragleave", event => { event.preventDefault(); el.classList.remove("drag"); });
        el.addEventListener("drop", event => handleDrop(event, kind));
      }

      root.addEventListener("click", async event => {
        const hitBtn = event.target.closest("[data-pool-hit-uuid]");
        if (hitBtn){
          const kind = hitBtn.getAttribute("data-pool-hit-kind");
          const uuid = hitBtn.getAttribute("data-pool-hit-uuid");
          const doc = await byUUID(uuid);
          if (!doc) return ui.notifications.warn("Could not resolve that Item.");
          await addDocumentToPool(kind === "stock" ? dynamic.stockPool : dynamic.salePool, doc);
          if (kind === "stock"){ stockSearchInput.value = ""; stockSearchResults.hidden = true; }
          else { saleSearchInput.value = ""; saleSearchResults.hidden = true; }
          rerenderPools(); await persist(root); return;
        }
        const remove = event.target.closest("[data-pool-remove]")?.getAttribute("data-pool-remove");
        if (remove){
          const [kind, index] = remove.split(":");
          (kind === "stock" ? dynamic.stockPool : dynamic.salePool).splice(Number(index), 1);
          rerenderPools(); await persist(root); return;
        }
        if (event.target.closest("[data-stock-add]")) return addByName("stock");
        if (event.target.closest("[data-sale-add]")) return addByName("sale");
        if (event.target.closest("[data-generate]")){
          readForm(root); dynamic.enabled = true;
          const count = await fillDynamicStock(shop, {replace:true, defaults:db.defaults});
          scheduleNextCycle(shop, calendarTimestamp()); await persist(root);
          ui.notifications.info(`Generated ${count} dynamic products for ${shop.name}.`); return;
        }
        if (event.target.closest("[data-cycle]")){
          readForm(root); await runNpcCycle(shop, calendarTimestamp(), {replace:false, defaults:db.defaults}); await persist(root);
          ui.notifications.info(`NPC stock cycle completed for ${shop.name}.`); return;
        }
        if (event.target.closest("[data-sale-test]")){
          readForm(root);
          if (!shopIsOnActiveScene(shop)) return ui.notifications.warn("Activate this Vendit's Scene before sending a CitiNet test ping.");
          if (!shop.tileUuid) return ui.notifications.warn("Bind this Vendit to a Tile before sending a CitiNet location ping.");
          const item = await activateSaleOnShop(shop, calendarTimestamp(), db.defaults);
          if (!item) return ui.notifications.warn("No sale item could be resolved from this Vendit's configured table, pack, or list.");
          await persist(root); await postCitiNetSale(shop, item, {requireActiveScene:true, era2045:!!db.era2045}); return;
        }
        if (event.target.closest("[data-bind-tile]")){
          const tiles = selectedTileDocuments();
          if (tiles.length !== 1) return ui.notifications.warn("Select exactly one Tile on the current scene first.");
          await bindVenditToTile(shop, tiles[0], db); await persist(root);
          await refreshDynTileStatus();
          ui.notifications.info(`${shop.name} bound to selected Tile.`); return;
        }
        if (event.target.closest("[data-clear-tile]")){
          await clearBoundTileFlag(shop); await persist(root);
          await refreshDynTileStatus();
          ui.notifications.info(`Cleared bound Tile from ${shop.name}.`); return;
        }
        const templateButton = event.target.closest("[data-template]");
        if (templateButton){
          await persist(root);
          if (isTemplate()){
            db.defaults.dynamic.autoTileTemplateId = "";
            ui.notifications.info("Auto-Tile template cleared. Matching Tiles will use Vendit global defaults until another template is selected.");
          } else {
            db.defaults.dynamic.autoTileTemplateId = shop.id;
            ui.notifications.info(`${shop.name} is now the Auto-Tile template.`);
          }
          await saveAll(db);
          const active = isTemplate();
          templateButton.querySelector("span").textContent = active ? "Clear Auto-Tile Template" : "Set as Auto-Tile Template";
          templateButton.querySelector("i").className = `fas ${active ? "fa-unlink" : "fa-clone"}`;
          root.querySelector(".template-status").innerHTML = `Auto-Tile Template: <b>${active ? "YES" : "NO"}</b>`;
        }
      });
    }
  });
}
async function openDynamicManager(externalDB=null){
  const bodyId = `vendit-network-${makeId()}`;
  const db = externalDB || await loadAll();
  const accent = db.era2045 ? "#E64539" : "#00FFF7";
  const style = document.createElement("style"); style.textContent = makeCSS(bodyId, accent);
  const globalDynamic = db.defaults.dynamic;

  let netQuery = "";
  let netFilter = "all";
  const curScene = currentSceneId();
  const matchesNet = (shop) => {
    const q = netQuery.trim().toLowerCase();
    const sc = shop.sceneName || game.scenes?.get?.(shop.sceneId)?.name || "Any Scene";
    if (q && !`${shop.name || ""} ${shop.id || ""} ${sc}`.toLowerCase().includes(q)) return false;
    const dyn = !!shop.dynamic?.enabled;
    if (netFilter === "current") return Boolean(shop.sceneOnly && curScene && shop.sceneId === curScene);
    if (netFilter === "dynamic") return dyn;
    if (netFilter === "static") return !dyn;
    return true;
  };
  const renderRows = () => {
    const all = Object.values(db.vendits || {}).sort((a,b)=>a.name.localeCompare(b.name));
    if (!all.length) return `<div class="muted">Create a Vendit first, then configure it for dynamic stock.</div>`;
    const list = all.filter(matchesNet);
    if (!list.length) return `<div class="muted">No Vendits match the current filter.</div>`;
    return list.map(shop => {
      const dynamic = shop.dynamic || defaultDynamicSettings();
      const status = dynamic.enabled ? "Dynamic" : "Static";
      const products = (shop.items || []).filter(item => item.dynamicManaged).length;
      const template = globalDynamic.autoTileTemplateId === shop.id ? `<span class="badge secondary">AUTO-TILE TEMPLATE</span>` : "";
      return `<div class="card manager-card"><div class="grid2"><div><div class="name">${esc(shop.name)} <span class="badge">${status}</span> ${template}</div><div class="muted">${products} generated products · ${esc(shop.sceneName || "Any Scene")}${shop.tileUuid ? " · Tile Bound" : " · Unbound"}</div></div><button class="btn" data-config="${esc(shop.id)}"><i class="fas fa-cogs"></i> Configure</button></div></div>`;
    }).join("");
  };

  const templateName = () => db.vendits?.[globalDynamic.autoTileTemplateId]?.name || "None";
  const content = `
  <div id="${bodyId}"><div class="wrap">
    <div class="status-strip"><b>VENDIT NETWORK CONTROL</b><span>${db.era2045 ? "2045 REDLINE" : "2077 CITINET"}</span></div>
    <div class="title">Dynamic Network</div>
    <div class="card feature">
      <div class="section-title">Automatic Tile Provisioning</div>
      <label class="inline"><input type="checkbox" class="g-auto" ${globalDynamic.autoTiles ? "checked" : ""}> Auto-create a dynamic Vendit when a newly created Tile matches a keyword</label>
      <label style="margin-top:8px">Tile Name/Image Keywords<input type="text" class="g-keywords" value="${esc(globalDynamic.autoTileKeywords || "")}"></label>
      <div class="field-grid" style="margin-top:8px">
        <label>Daily CitiNet Pings Min<input type="number" class="g-ping-min" min="0" max="48" value="${globalDynamic.salePingsMin}"></label>
        <label>Daily CitiNet Pings Max<input type="number" class="g-ping-max" min="0" max="48" value="${globalDynamic.salePingsMax}"></label>
      </div>
      <div class="status-strip" style="margin-top:9px"><span>Auto-Tile Template: <b class="template-name">${esc(templateName())}</b></span><button class="btn danger" type="button" data-clear-template ${globalDynamic.autoTileTemplateId ? "" : "disabled"}><i class="fas fa-unlink"></i> Clear Template</button></div>
      <div class="muted" style="margin-top:7px">The template is only a blueprint for dynamic settings, source pools, and sale rules. Every matching Tile receives its own unique Vendit and fresh 3–6 product inventory. With no template selected, new auto-Tiles use global defaults.</div>
    </div>
    <div class="action-grid">
      <button class="btn" data-process><i class="fas fa-forward"></i> Process Due Stock</button>
      <button class="btn" data-scene-sale><i class="fas fa-broadcast-tower"></i> Send Active Scene Test Ping</button>
      <button class="btn secondary" data-binder><i class="fas fa-code"></i> Create / Repair Binder Macro</button>
    </div>
    <div class="manager-filter-bar">
      <div class="manager-search-row">
        <div class="manager-search-wrap"><i class="fas fa-search"></i><input type="search" class="manager-search" data-net-search placeholder="Filter Vendits by name, ID, or Scene…"></div>
      </div>
      <div class="filter-chips" data-net-chips>
        <button type="button" class="filter-chip active" data-net-filter="all">All</button>
        <button type="button" class="filter-chip" data-net-filter="current">Current Scene</button>
        <button type="button" class="filter-chip" data-net-filter="dynamic">Dynamic</button>
        <button type="button" class="filter-chip" data-net-filter="static">Static</button>
      </div>
    </div>
    <div class="list" data-network-list>${renderRows()}</div>
  </div></div>`;

  openVenditDialog({
    title: "Vendit Dynamic Network",
    content,
    bodyId,
    accent,
    style,
    resizable: true,
    onSave: async (root) => {
      globalDynamic.autoTiles = root.querySelector(".g-auto").checked;
      globalDynamic.autoTileKeywords = root.querySelector(".g-keywords").value.trim();
      const previousPingsMin = globalDynamic.salePingsMin;
      const previousPingsMax = globalDynamic.salePingsMax;
      globalDynamic.salePingsMin = clampInt(root.querySelector(".g-ping-min").value, 0, 48);
      globalDynamic.salePingsMax = clampInt(root.querySelector(".g-ping-max").value, globalDynamic.salePingsMin, 48);
      // Rebuild on the next calendar tick when the GM changes the ping range.
      if (previousPingsMin !== globalDynamic.salePingsMin || previousPingsMax !== globalDynamic.salePingsMax) db.runtime.saleDayKey = "";
      db.defaults.dynamic = globalDynamic; await saveAll(db);
    },
    onRender: (root) => {
      const netList = root.querySelector("[data-network-list]");
      const netSearch = root.querySelector("[data-net-search]");
      const netChips = root.querySelector("[data-net-chips]");
      const refreshNet = () => { if (netList) netList.innerHTML = renderRows(); };
      netSearch?.addEventListener("input", () => { netQuery = netSearch.value || ""; refreshNet(); });
      netChips?.addEventListener("click", ev => {
        const chip = ev.target.closest("[data-net-filter]");
        if (!chip) return;
        netFilter = chip.getAttribute("data-net-filter") || "all";
        netChips.querySelectorAll(".filter-chip").forEach(c => c.classList.toggle("active", c === chip));
        refreshNet();
      });
      root.addEventListener("click", async event => {
        const id = event.target.closest("[data-config]")?.getAttribute("data-config");
        if (id) return openDynamicConfig(id, db);
        if (event.target.closest("[data-process]")){
          await processCalendarTick({allowSalePing:false, forceStock:true}); ui.notifications.info("Vendit dynamic stock processed."); return;
        }
        if (event.target.closest("[data-scene-sale]")){
          const fresh = await loadAll();
          if (!await fireRandomSceneSale(fresh, calendarTimestamp())) return ui.notifications.warn("No sale-enabled Vendit with a valid table, pack, or list is configured on the active Scene.");
          await saveAll(fresh); return;
        }
        if (event.target.closest("[data-binder]")){
          await ensureBinderMacro({repair:true, notify:true}); return;
        }
        if (event.target.closest("[data-clear-template]")){
          globalDynamic.autoTileTemplateId = ""; db.defaults.dynamic = globalDynamic; await saveAll(db);
          root.querySelector(".template-name").textContent = "None";
          event.target.closest("[data-clear-template]").disabled = true;
          root.querySelector("[data-network-list]").innerHTML = renderRows();
          ui.notifications.info("Auto-Tile template cleared.");
        }
      });
    }
  });
}

/* -------------------- Options dialog -------------------- */
async function openOptions(externalDB=null){
  const bodyId = `vendit-options-${makeId()}`;
  const db = externalDB || await loadAll();
  const accent = db.era2045 ? "#E64539" : "#00FFF7";
  const style = document.createElement("style"); style.textContent = makeCSS(bodyId, accent);

  const content = `
  <div id="${bodyId}"><div class="wrap">
    <div class="status-strip"><b>VENDIT SYSTEM SETTINGS</b><span>${db.era2045 ? "2045" : "2077"}</span></div>
    <div class="title">Options</div>
    <div class="card feature">
      <div class="section-title">Default Sources</div>
      <label>Default Compendium Pack Key(s)<textarea class="pack" placeholder="package.pack — one per line or separated by commas">${esc(db.defaults?.packKey||"")}</textarea></label>
      <label style="margin-top:8px">Default Roll Table(s) (UUID/Name/pack::name)<textarea class="table" placeholder="One per line or separated by commas">${esc(db.defaults?.rollTable||"")}</textarea></label>
      <div class="action-grid" style="margin-top:8px"><button class="btn" type="button" data-test-pack>Check Pack Defaults</button><button class="btn" type="button" data-test-table>Test RollTable Default</button></div>
      <div class="muted" style="margin-top:6px">If both fields are blank, Quick Add searches all world items and all Item compendiums.</div>
    </div>
    <div class="card">
      <div class="section-title">Era Skin & Tile Helper</div>
      <label class="inline"><input type="checkbox" class="era" ${db.era2045?"checked":""}> Use the <b>2045 redline</b> Vendit skin. Unchecked uses the 2077 cyan/yellow Vendit skin.</label>
      <label style="margin-top:9px">Player Interaction Range (grid spaces)<input type="number" class="interaction-range" min="0" max="12" step="1" value="${Number(db.defaults?.interactionRangeSquares ?? 2)}"></label>
      <div class="muted" style="margin-top:4px">Tile-bound Vendits only open for players within this many grid spaces. GMs can always Preview from anywhere.</div>
      <div class="action-grid" style="margin-top:9px"><button class="btn secondary" type="button" data-binder><i class="fas fa-code"></i> Create / Repair Vendit Binder</button></div>
      <div class="muted" style="margin-top:6px">The generated Binder macro forwards Monk's Tile/token context and still accepts legacy <code>id=YOUR-ID</code> arguments.</div>
    </div>
  </div></div>`;

  openVenditDialog({
    title: "Vendit Options",
    content,
    bodyId,
    accent,
    style,
    resizable: true,
    onSave: async (root) => {
      db.defaults = {
        ...(db.defaults||{}),
        packKey:root.querySelector(".pack").value.trim(),
        rollTable:root.querySelector(".table").value.trim(),
        interactionRangeSquares:Math.max(0, Math.min(12, Number(root.querySelector(".interaction-range")?.value ?? 2)))
      };
      db.era2045 = !!root.querySelector(".era").checked; await saveAll(db);
    },
    onRender: (root) => {
      bindSourceDropTarget(root.querySelector(".pack"), "pack");
      bindSourceDropTarget(root.querySelector(".table"), "table");
      root.querySelector("[data-test-pack]")?.addEventListener("click", () => {
        const packs = resolveItemPacks(root.querySelector(".pack").value);
        if (!packs.length) return ui.notifications.warn("No Item compendium matched those pack keys.");
        ui.notifications.info(`Matched ${packs.length} Item compendium${packs.length===1?"":"s"}: ${packs.map(pack=>pack.title||pack.collection).join(", ")}`);
      });
      root.querySelector("[data-test-table]")?.addEventListener("click", async () => {
        const preview = await previewRollTable(root.querySelector(".table").value);
        if (!preview.count) return ui.notifications.warn("No RollTable matched those references.");
        if (!preview.rolled?.results?.length) return ui.notifications.warn("The RollTable matched, but produced no usable result.");
        ui.notifications.info(`Matched ${preview.count} RollTable${preview.count===1?"":"s"}.`);
      });
      root.querySelector("[data-binder]")?.addEventListener("click", () => ensureBinderMacro({repair:true, notify:true}));
    }
  });
}

/* -------------------- Admin UI -------------------- */
async function openAdmin() {
  if (!game.user.isGM) return ui.notifications.warn("Only a GM can open the Vendit Manager.");
  const bodyId = `vendit-${makeId()}`;
  const sceneId = currentSceneId();
  const sceneLabel = currentSceneName() || "Current Scene";
  const db = await loadAll();
  const accent = db.era2045 ? "#E64539" : "#00FFF7";
  const style = document.createElement("style"); style.textContent = makeCSS(bodyId, accent);
  let searchQuery = "";
  let activeFilter = "all";

  function venditMatchesFilter(v){
    const q = searchQuery.trim().toLowerCase();
    const scName = v.sceneOnly ? (v.sceneName || game.scenes?.get?.(v.sceneId)?.name || v.sceneId || "(scene)") : "Any Scene";
    if (q && !`${v.name || ""} ${v.id || ""} ${scName}`.toLowerCase().includes(q)) return false;
    const isDyn = !!v.dynamic?.enabled;
    if (activeFilter === "current") return Boolean(v.sceneOnly && sceneId && v.sceneId === sceneId);
    if (activeFilter === "any") return !v.sceneOnly;
    if (activeFilter === "dynamic") return isDyn;
    if (activeFilter === "static") return !isDyn;
    if (activeFilter === "unbound") return !v.tileUuid;
    return true;
  }

  function renderCard(v){
    const sc = v.sceneOnly ? (v.sceneName || game.scenes?.get?.(v.sceneId)?.name || v.sceneId || "(scene)") : "Any Scene";
    const template = db.defaults?.dynamic?.autoTileTemplateId === v.id ? `<span class="badge secondary">TEMPLATE</span>` : "";
    const itemCount = (v.items || []).length;
    return `<div class="card manager-card" data-id="${esc(v.id)}">
      <div class="grid2">
        <div style="min-width:0">
          <div class="name">${esc(v.name)} <span class="badge">${v.dynamic?.enabled ? "Dynamic" : "Static"}</span> ${template}</div>
          <div class="muted">ID ${esc(v.id)} · ${esc(sc)} · ${itemCount} item${itemCount===1?"":"s"}${v.tileUuid ? " · Tile Bound" : " · Unbound"}</div>
        </div>
        <div class="item-controls">
          <button class="btn icon-btn" data-copy-script="${esc(v.id)}" title="Copy openShop script"><i class="fas fa-copy"></i></button>
          <button class="btn" data-dynamic="${esc(v.id)}"><i class="fas fa-network-wired"></i> Dynamic</button>
          <button class="btn" data-edit="${esc(v.id)}"><i class="fas fa-edit"></i> Edit</button>
          <button class="btn icon-btn danger" data-del="${esc(v.id)}" title="Delete Vendit"><i class="fas fa-trash"></i></button>
        </div>
      </div>
    </div>`;
  }

  function renderList() {
    const all = Object.values(db.vendits || {}).sort((a,b)=>a.name.localeCompare(b.name));
    if (!all.length) return `<div class="muted" style="padding:10px">No Vendits yet. Click <b>New Vendit</b> to create one.</div>`;
    const filtered = all.filter(venditMatchesFilter);
    if (!filtered.length) return `<div class="muted" style="padding:10px">No Vendits match the current search/filter.</div>`;

    const groups = new Map();
    for (const v of filtered){
      let key, label, order;
      if (!v.sceneOnly){
        key = "__any__"; label = "Any Scene / Portable"; order = 2;
      } else if (sceneId && v.sceneId === sceneId){
        key = "__current__"; label = `Current Scene — ${sceneLabel}`; order = 0;
      } else {
        const sName = v.sceneName || game.scenes?.get?.(v.sceneId)?.name || v.sceneId || "Unassigned Scene";
        key = `scene:${v.sceneId || sName}`; label = `Scene — ${sName}`; order = 1;
      }
      if (!groups.has(key)) groups.set(key, { key, label, order, items: [] });
      groups.get(key).items.push(v);
    }

    const sortedGroups = [...groups.values()].sort((a,b) => a.order - b.order || a.label.localeCompare(b.label));
    const autoExpandAll = Boolean(searchQuery.trim()) || sortedGroups.length <= 2;
    return sortedGroups.map(g => {
      const openAttr = (autoExpandAll || g.order === 0 || g.order === 2) ? "open" : "";
      return `<details class="scene-group" ${openAttr}>
        <summary><span><span class="scene-caret">▸</span>${esc(g.label)}</span><span class="badge">${g.items.length}</span></summary>
        <div class="scene-group-body">${g.items.map(renderCard).join("")}</div>
      </details>`;
    }).join("");
  }

  function countSummary(){
    const all = Object.values(db.vendits || {});
    const shown = all.filter(venditMatchesFilter).length;
    return `${shown} / ${all.length} Vendits`;
  }

  const tipHTML = `
  <div class="status-strip">
    <span><b>Tile helper:</b> use <code>Vendit Binder</code> in Monk's Active Tile Triggers, or click <i class="fas fa-copy"></i> to copy a direct script.</span>
    <button class="btn secondary" type="button" data-binder><i class="fas fa-code"></i> Repair Binder</button>
  </div>`;

  const content = `
  <div id="${bodyId}">
    <div class="wrap">
      <div class="ct-banner">
        <div>
          <span class="kicker">${db.era2045 ? "VENDIT RETAIL ADMIN // 2045 RED" : "VENDIT RETAIL ADMIN // 2077 CITINET"}</span>
          <h2>Vendit Manager</h2>
        </div>
        <i class="fas fa-store"></i>
      </div>
      <div class="toolbar">
        <button class="btn" data-new><i class="fas fa-plus-circle"></i> New Vendit</button>
        <button class="btn" data-network><i class="fas fa-network-wired"></i> Dynamic Network</button>
        <button class="btn" data-opts><i class="fas fa-sliders-h"></i> Options</button>
      </div>
      <div class="manager-filter-bar">
        <div class="manager-search-row">
          <div class="manager-search-wrap">
            <i class="fas fa-search"></i>
            <input type="search" class="manager-search" placeholder="Filter by Vendit name, ID, or Scene…">
          </div>
          <span class="manager-count" data-manager-count>${countSummary()}</span>
        </div>
        <div class="filter-chips" data-filter-chips>
          <button type="button" class="filter-chip active" data-filter="all">All</button>
          <button type="button" class="filter-chip" data-filter="current">Current Scene</button>
          <button type="button" class="filter-chip" data-filter="any">Any Scene</button>
          <button type="button" class="filter-chip" data-filter="dynamic">Dynamic</button>
          <button type="button" class="filter-chip" data-filter="static">Static</button>
          <button type="button" class="filter-chip" data-filter="unbound">Unbound</button>
        </div>
      </div>
      <div class="list" data-list>${renderList()}</div>
      ${tipHTML}
    </div>
  </div>`;

  openVenditDialog({
    title: "Vendit Manager",
    content,
    bodyId,
    accent,
    style,
    onRender: (root, app) => {
      const $list = root.querySelector("[data-list]");
      const $count = root.querySelector("[data-manager-count]");
      const $search = root.querySelector(".manager-search");
      const $chips = root.querySelector("[data-filter-chips]");

      const refresh = ()=>{
        $list.innerHTML = renderList();
        if ($count) $count.textContent = countSummary();
        autosizeDialog(app, bodyId);
      };

      $search?.addEventListener("input", ()=>{
        searchQuery = $search.value || "";
        refresh();
      });
      $chips?.addEventListener("click", (ev)=>{
        const chip = ev.target.closest("[data-filter]");
        if (!chip) return;
        activeFilter = chip.getAttribute("data-filter") || "all";
        $chips.querySelectorAll(".filter-chip").forEach(c => c.classList.toggle("active", c === chip));
        refresh();
      });

      root.querySelector("[data-new]").addEventListener("click", ()=> editVendit());
      root.querySelector("[data-network]").addEventListener("click", ()=> openDynamicManager(db));
      root.querySelector("[data-opts]").addEventListener("click", ()=> openOptions(db));
      root.querySelector("[data-binder]")?.addEventListener("click", ()=> ensureBinderMacro({repair:true, notify:true}));

      $list.addEventListener("click", async (ev)=>{
        const idCopy = ev.target.closest("[data-copy-script]")?.getAttribute("data-copy-script");
        const idDynamic = ev.target.closest("[data-dynamic]")?.getAttribute("data-dynamic");
        const idEdit = ev.target.closest("[data-edit]")?.getAttribute("data-edit");
        const idDel  = ev.target.closest("[data-del]")?.getAttribute("data-del");
        if (idCopy) return copyVenditText(`game.vendit.openShop("${idCopy}")`, "Vendit script");
        if (idDynamic) return openDynamicConfig(idDynamic, db);
        if (idEdit) return editVendit(db.vendits[idEdit]);
        if (idDel) {
          const ok = await confirmVenditAction({
            title:"Delete Vendit",
            content:`<p>Delete <b>${esc(db.vendits[idDel]?.name ?? idDel)}</b>?</p>`
          });
          if (!ok) return;
          await deleteVendit(db, idDel);
          ui.notifications.info("Vendit deleted and any direct Tile/template binding was cleared.");
          refresh();
        }
      });

      async function editVendit(v=null){
        const editorBodyId = `vendit-edit-${makeId()}`;
        const data = v ? foundry.utils.deepClone(v) : {
          id: makeId(), name: "New Vendit", sceneOnly: true,
          sceneId, sceneName: canvas?.scene?.name ?? "",
          packKey: db.defaults?.packKey ?? "",
          rollTable: db.defaults?.rollTable ?? "",
          items:[],
          tileUuid:"",
          dynamic:defaultDynamicSettings()
        };

        db.vendits[data.id] = data; await saveAll(db); // ensure it exists immediately
        refresh();

        const content = `
        <div id="${editorBodyId}">
          <div class="wrap">
            <div class="status-strip"><b>VENDIT INVENTORY EDITOR</b><span>${data.dynamic?.enabled ? "DYNAMIC" : "STATIC"}</span></div>
            <div class="source-grid identity-grid">
              <label class="identity-name">Name<br><input type="text" class="v-name" value="${esc(data.name)}"></label>
              <label class="identity-id">ID (for triggers)<br><input type="text" class="v-id" value="${esc(data.id)}"></label>
            </div>
            <div class="row">
              <label class="row" style="gap:6px">
                <input type="checkbox" class="v-scene" ${data.sceneOnly?"checked":""}> Only on <b>${esc(canvas?.scene?.name ?? "this scene")}</b>
              </label>
            </div>
            <div class="row" style="flex-direction:column; align-items:stretch">
              <label>Compendium Pack Key (override)<br><input type="text" class="v-pack" value="${esc(data.packKey||"")}"></label>
              <label>Roll Table (UUID/name/pack::name, override)<br>
                <div class="row" style="gap:6px; width:100%">
                  <input style="flex:1" type="text" class="v-table" value="${esc(data.rollTable||"")}">
                  <button class="btn" data-testr>Test Roll</button>
                  <button class="btn" data-preview>Preview</button>
                </div>
              </label>
              <div class="muted">If both fields are blank, Quick Add searches all world items and all Item compendiums.</div>
            </div>
            <div class="card">
              <div class="section-title">Tile Binding</div>
              <div class="row" style="margin-bottom:6px">
                <button type="button" class="btn" data-edit-bind-tile><i class="fas fa-link"></i> Bind Selected Tile</button>
                <button type="button" class="btn danger" data-edit-clear-tile ${data.tileUuid ? "" : "disabled"}><i class="fas fa-unlink"></i> Clear / Unbind Tile</button>
              </div>
              <div class="muted" data-edit-tile-status>Checking bound Tile…</div>
            </div>
            <div class="row" style="align-items:flex-start">
              <div class="v-search-wrap">
                <input type="text" class="v-quick" autocomplete="off" placeholder="Search items (world + all packs)…">
                <div class="v-search-results" data-quick-results hidden></div>
              </div>
              <button class="btn" data-qadd>Add</button>
            </div>
            <div class="drop" data-drop>Drag items here to add</div>
            <div class="list" data-items>${renderItems()}</div>
          </div>
        </div>`;

        function renderItems(){
          if (!data.items.length) return `<div class="muted">No items yet.</div>`;
          return data.items.map((it, i)=>`
            <div class="card" data-i="${i}">
              <div class="item-row">
                <div class="item-left">
                  <img class="thumb" src="${it.img || 'icons/svg/box.svg'}">
                  <div class="item-copy">
                    <div class="name" title="${esc(it.name)}">${esc(it.name)}</div>
                    <div class="muted">Price ${it.price|0} eb</div>
                  </div>
                </div>
                <div class="item-controls">
                  <label>Qty<input type="number" class="qty" min="0" step="1" value="${(it.infinite?0:(it.qty??1))|0}" ${it.infinite?'disabled':''}></label>
                  <label class="inline" style="min-width:48px"><input type="checkbox" class="inf" ${it.infinite?'checked':''}>∞</label>
                  <label>Price<input type="number" class="price" min="0" step="1" value="${it.price|0}"></label>
                  <button class="btn icon-btn danger" data-rem="${i}" title="Delete"><i class="fas fa-times"></i></button>
                </div>
              </div>
            </div>
          `).join("");
        }

        const style2 = document.createElement("style"); style2.textContent = makeCSS(editorBodyId, accent);
        openVenditDialog({
          title: `Edit Vendit — ${data.name}`,
          content,
          bodyId: editorBodyId,
          accent,
          style: style2,
          onSave: async (root) => {
            data.name      = root.querySelector(".v-name").value.trim() || data.name;
            const newId    = root.querySelector(".v-id").value.trim()   || data.id;
            data.sceneOnly = root.querySelector(".v-scene").checked;
            if (data.sceneOnly) { data.sceneId = sceneId; data.sceneName = canvas?.scene?.name ?? ""; }
            data.packKey   = root.querySelector(".v-pack").value.trim();
            data.rollTable = root.querySelector(".v-table").value.trim();

            if (newId !== data.id && db.vendits?.[newId]) {
              ui.notifications.warn("That Vendit ID is already in use. Choose a unique ID.");
              return false;
            }

            if (newId !== data.id) {
              const oldId = data.id;
              delete db.vendits[oldId];
              data.id = newId;
              if (db.defaults?.dynamic?.autoTileTemplateId === oldId) db.defaults.dynamic.autoTileTemplateId = newId;
              if (data.tileUuid){
                try{
                  const tile = await fromUuid(data.tileUuid);
                  if (tile?.documentName === "Tile" && venditIdFromTile(tile) === oldId) await tile.setFlag(MODULE_ID, "venditId", newId);
                }catch(error){ console.warn("Vendit | Could not update Tile after Vendit ID change", error); }
              }
            }
            db.vendits[data.id] = data; await saveAll(db);
            refresh();
          },
          onRender: (root, app) => {
            const $items    = root.querySelector("[data-items]");
            const $drop     = root.querySelector("[data-drop]");
            const $quick    = root.querySelector(".v-quick");
            const $quickResults = root.querySelector("[data-quick-results]");
            const $packIn   = root.querySelector(".v-pack");
            const $tableIn  = root.querySelector(".v-table");
            const $editTileStatus = root.querySelector("[data-edit-tile-status]");
            const $editClearTile = root.querySelector("[data-edit-clear-tile]");
            const quickSearchIndex = [];

            const refreshEditTileStatus = async () => {
              const info = await inspectVenditBoundTile(data);
              if ($editClearTile) $editClearTile.disabled = !info.bound;
              if (!$editTileStatus) return;
              if (!info.bound) $editTileStatus.innerHTML = `No Tile bound to this Vendit.`;
              else if (info.exists) $editTileStatus.innerHTML = `Bound to <b>${esc(info.tileName)}</b> (${esc(info.sceneName)}) · <code>${esc(info.uuid)}</code>`;
              else $editTileStatus.innerHTML = `<b>Deleted / Missing Tile</b> <span class="badge missing">MISSING</span> · <code>${esc(info.uuid)}</code>`;
            };
            refreshEditTileStatus();

            // prevent Enter from submitting the entire dialog
            root.addEventListener("keydown",(e)=>{
              if (e.key==="Enter"){ e.preventDefault(); e.stopPropagation(); }
              if (e.key==="Escape" && $quickResults){ $quickResults.hidden = true; }
            }, true);
            root.addEventListener("click", (e) => {
              if (!e.target.closest(".v-search-wrap") && $quickResults) $quickResults.hidden = true;
            });

            function renderQuickHits(){
              if (!$quickResults || !$quick) return;
              const q = $quick.value.trim().toLowerCase();
              if (!q){ $quickResults.hidden = true; $quickResults.innerHTML = ""; return; }
              const allHits = quickSearchIndex
                .filter(e => e.name.toLowerCase().includes(q) || e.source.toLowerCase().includes(q))
                .sort((a,b) => (a.name.toLowerCase().startsWith(q)?0:1) - (b.name.toLowerCase().startsWith(q)?0:1) || a.name.localeCompare(b.name));
              const hits = allHits.slice(0, 80);
              if (!hits.length){ $quickResults.innerHTML = `<div class="muted" style="padding:6px">No matching Items.</div>`; $quickResults.hidden = false; return; }
              $quickResults.innerHTML = `<div class="v-search-count">Showing ${hits.length} of ${allHits.length} matches</div>` + hits.map(e =>
                `<button type="button" class="v-search-hit" data-quick-uuid="${esc(e.uuid)}"><img src="${esc(e.img)}"><span class="hit-name">${esc(e.name)}</span><span class="hit-price">${e.price|0} eb</span><span class="src">${esc(e.source)}</span></button>`
              ).join("");
              $quickResults.hidden = false;
            }
            $quick?.addEventListener("input", renderQuickHits);
            $quick?.addEventListener("focus", renderQuickHits);

            async function buildSuggestions(){
              quickSearchIndex.length = 0;
              const seenUuid = new Set();
              const configuredPack = $packIn.value.trim() || db.defaults.packKey;
              const packs = configuredPack ? resolveItemPacks(configuredPack) : game.packs.filter(pack => pack.documentName === "Item");
              if (!configuredPack){
                for (const item of game.items){
                  const name = item.name?.trim();
                  if (!name || !item.uuid || seenUuid.has(item.uuid)) continue;
                  seenUuid.add(item.uuid);
                  quickSearchIndex.push({uuid:item.uuid, name, img:item.img||"icons/svg/item-bag.svg", price:getItemMarketPrice(item), source:"World"});
                }
              }
              for (const pack of packs){
                try{
                  const index = await pack.getIndex({fields:["name","img","system.price"]});
                  for (const entry of index){
                    const name = entry.name?.trim(); if (!name) continue;
                    const uuid = `Compendium.${pack.collection}.Item.${entry._id}`;
                    if (seenUuid.has(uuid)) continue;
                    seenUuid.add(uuid);
                    const price = Math.max(0, Number(entry.system?.price?.market ?? entry.system?.price ?? 0)|0);
                    quickSearchIndex.push({uuid, name, img:entry.img||"icons/svg/item-bag.svg", price, source:pack.title||pack.collection});
                  }
                }catch{}
              }
              quickSearchIndex.sort((a,b)=>a.name.localeCompare(b.name));
              if ($quick?.value.trim()) renderQuickHits();
            }
            buildSuggestions();
            $packIn.addEventListener("change", buildSuggestions);
            bindSourceDropTarget($packIn, "pack", () => buildSuggestions());
            bindSourceDropTarget($tableIn, "table");

            async function commit(){ db.vendits[data.id]=data; await saveAll(db); refresh(); }

            root.addEventListener("input", async (ev)=>{
              const card = ev.target.closest(".card"); const idx = Number(card?.getAttribute("data-i"));
              if (Number.isNaN(idx) || !data.items[idx]) return;
              const it = data.items[idx];
              if (ev.target.classList.contains("price")){
                it.price = Math.max(0, Number(ev.target.value|0));
                it.basePrice = it.price;
                it.regularPrice = it.price;
                it.priceFactor = 100;
                it.saleUntil = 0;
                it.saleFactor = 0;
                await commit();
              }
              if (ev.target.classList.contains("qty"))  { it.qty   = Math.max(0, Number(ev.target.value|0)); await commit(); }
            });

            root.addEventListener("change", async (ev)=>{
              if (ev.target.classList.contains("inf")){
                const card = ev.target.closest(".card"); const idx = Number(card?.getAttribute("data-i")); if (Number.isNaN(idx)) return;
                const it = data.items[idx]; it.infinite = ev.target.checked;
                const q = card.querySelector(".qty"); if (q){ q.disabled = it.infinite; if (it.infinite) q.value = 0; }
                await commit();
              }
            });

            async function doQuickAdd(){
              const name = $quick.value.trim(); if (!name) return;
              const packKey = $packIn.value.trim() || db.defaults.packKey;
              const doc = packKey ? await findItemByNameFromPack(packKey, name) : await findItemAnywhere(name);
              if (!doc) return ui.notifications.warn(packKey ? `Item not found in the configured compendium pack(s): ${name}` : `Item not found: ${name}`);
              const price = (doc.system?.price?.market != null) ? Number(doc.system.price.market) : (Number(doc.system?.price) || 0);
              const cleanPrice = Math.max(0, price|0);
              data.items.push({ uuid: doc.uuid, name: doc.name, img: doc.img, price:cleanPrice, basePrice:cleanPrice, regularPrice:cleanPrice, priceFactor:100, qty:1, infinite:false, dynamicManaged:false, saleUntil:0, saleFactor:0 });
              if ($items) $items.innerHTML = renderItems();
              $quick.value = "";
              await commit(); autosizeDialog(app, editorBodyId);
            }

            root.addEventListener("click", async (ev)=>{
              const quickUuid = ev.target.closest("[data-quick-uuid]")?.getAttribute("data-quick-uuid");
              if (quickUuid){
                const doc = await byUUID(quickUuid);
                if (!doc) return ui.notifications.warn("Could not resolve that Item.");
                const price = (doc.system?.price?.market != null) ? Number(doc.system.price.market) : (Number(doc.system?.price) || 0);
                const cleanPrice = Math.max(0, price|0);
                data.items.push({ uuid: doc.uuid, name: doc.name, img: doc.img, price:cleanPrice, basePrice:cleanPrice, regularPrice:cleanPrice, priceFactor:100, qty:1, infinite:false, dynamicManaged:false, saleUntil:0, saleFactor:0 });
                if ($items) $items.innerHTML = renderItems();
                if ($quick) $quick.value = "";
                if ($quickResults) $quickResults.hidden = true;
                await commit(); autosizeDialog(app, editorBodyId); return;
              }
              if (ev.target.closest("[data-edit-bind-tile]")){
                const tiles = selectedTileDocuments();
                if (tiles.length !== 1) return ui.notifications.warn("Select exactly one Tile on the current scene first.");
                await bindVenditToTile(data, tiles[0], db);
                await commit(); await refreshEditTileStatus();
                ui.notifications.info(`${data.name} bound to selected Tile.`); return;
              }
              if (ev.target.closest("[data-edit-clear-tile]")){
                await clearBoundTileFlag(data);
                await commit(); await refreshEditTileStatus();
                ui.notifications.info(`Cleared bound Tile from ${data.name}.`); return;
              }
              const i = ev.target.closest("[data-rem]")?.getAttribute("data-rem");
              if (i != null) { data.items.splice(Number(i),1); if ($items) $items.innerHTML = renderItems(); await commit(); autosizeDialog(app, editorBodyId); }
              if (ev.target.closest("[data-qadd]")) return doQuickAdd();
              if (ev.target.closest("[data-testr]")){
                const ref = $tableIn.value.trim() || db.defaults.rollTable;
                const preview = await previewRollTable(ref);
                if (!preview.count) return ui.notifications.warn("RollTable not found.");
                if (!preview.rolled?.results?.length) return ui.notifications.warn("The RollTable matched, but produced no result.");
              }
              if (ev.target.closest("[data-preview]")){
                await commit();
                openShop(data.id);
              }
            });

            // Drag & drop
            function dragOver(e){ e.preventDefault(); $drop.classList.add("drag"); }
            function dragLeave(e){ e.preventDefault(); $drop.classList.remove("drag"); }
            async function onDrop(e){
              e.preventDefault(); $drop.classList.remove("drag");
              const raw = e.dataTransfer.getData("text/plain"); if (!raw) return;
              let d=null; try{ d=JSON.parse(raw);}catch{}
              if (!d || d.type!=="Item") return;
              const uuid = d.uuid || (d.pack ? `${d.pack}.Item.${d.id}` : `Item.${d.id}`);
              const doc  = await fromUuid(uuid); if (!doc) return;
              const price = (doc.system?.price?.market != null) ? Number(doc.system.price.market) : (Number(doc.system?.price) || 0);
              const cleanPrice = Math.max(0, price|0);
              data.items.push({ uuid, name: doc.name, img: doc.img, price:cleanPrice, basePrice:cleanPrice, regularPrice:cleanPrice, priceFactor:100, qty:1, infinite:false, dynamicManaged:false, saleUntil:0, saleFactor:0 });
              if ($items) $items.innerHTML = renderItems(); await commit(); autosizeDialog(app, editorBodyId);
            }
            $drop.addEventListener("dragover", dragOver);
            $drop.addEventListener("dragleave", dragLeave);
            $drop.addEventListener("drop", onDrop);

          },
          onClose: () => refresh()
        });
      }
    }
  });
}

/* -------------------- Player shop -------------------- */
async function openShop(venditId, {interactionTile=null, interactionToken=null, enforceProximity=false}={}){
  const bodyId = `vendit-shop-${makeId()}`;
  const sceneId = currentSceneId();
  if (isCalendarPrimaryGM()) await processCalendarTick({allowSalePing:false});
  const db = await loadAll();
  const shop = db.vendits?.[venditId];
  if(!shop) return ui.notifications.warn(`Vendit not found: ${venditId}`);
  if (shop.sceneOnly && sceneId && shop.sceneId && sceneId !== shop.sceneId && !game.user.isGM) return ui.notifications.warn("This Vendit is not available on this scene.");

  const items = shop.items||[];
  const preferredToken = getTokenObject(interactionToken);
  const buyer = preferredToken?.actor ?? canvas.tokens.controlled[0]?.actor ?? game.user.character;
  if(!buyer) return ui.notifications.warn("Select a token or set a Player Character.");

  // Any player interaction originating from a Tile is range-gated. A directly
  // bound Vendit is also range-gated even if somebody tries to call openShop by ID.
  if (!game.user.isGM && (enforceProximity || interactionTile || shop.tileUuid)){
    const check = await validateVenditProximity(shop, buyer, {
      tile:interactionTile,
      token:preferredToken,
      rangeSquares:Number(db.defaults?.interactionRangeSquares ?? 2)
    });
    if (!check.ok) return ui.notifications.warn(check.message);
  }

  const accent = db.era2045 ? "#E64539" : "#00FFF7";
  const style = document.createElement("style"); style.textContent = makeCSS(bodyId, accent);
  const eraKicker = db.era2045 ? "ZIGGURAT DATA POOL // 2045" : "CITINET RETAIL NODE // 2077";
  const saleNetLabel = db.era2045 ? "ZIGGURAT" : "CITINET";

  const renderItems = () => items.length ? items.map((it,i)=>{
    const soldOut = !it.infinite && Number(it.qty||0) <= 0;
    const stockText = it.infinite ? "∞ STOCK" : `${Number(it.qty||0)} LEFT`;
    const factor = it.saleUntil ? Number(it.saleFactor || 100) : Number(it.priceFactor || 100);
    const badge = it.saleUntil ? `<span class="badge secondary">${saleNetLabel} ${factor}%</span>` : (it.dynamicManaged && factor !== 100 ? `<span class="badge">MARKET ${factor}%</span>` : "");
    return `<div class="card product-card" data-product="${i}"><div class="item-row">
      <div class="item-left"><button type="button" class="inspect-image" data-inspect="${i}" title="Inspect item" aria-label="${esc('Inspect '+it.name)}"><img class="thumb" src="${esc(previewImagePath(it.img))}" alt=""></button><div class="item-copy"><button type="button" class="name inspect-name" data-inspect="${i}" title="Inspect item">${esc(it.name)}</button><div class="product-meta"><span class="price">${Number(it.price||0)} eb</span><span class="stock">${stockText}</span>${badge}</div></div></div>
      <button class="btn buy" data-i="${i}" ${soldOut?'disabled':''}><i class="fas ${soldOut?'fa-ban':'fa-shopping-cart'}"></i> ${soldOut?'SOLD OUT':'BUY'}</button>
    </div></div>`;
  }).join("") : `<div class="card"><div class="muted" style="padding:8px;text-align:center">NO INVENTORY // CHECK BACK LATER</div></div>`;

  const content = `<div id="${bodyId}"><div class="wrap machine-shell">
    <div class="machine-header">
      <div><div class="machine-kicker">${eraKicker}</div><div class="machine-title">VENDIT // ${esc(shop.name)}</div><div class="machine-sub">AUTOMATED LOCAL INVENTORY · PRICE LIVE AT DISPENSE</div></div>
      <div class="machine-buyer"><span>AUTHENTICATED BUYER</span><b>${esc(buyer.name)}</b></div>
    </div>
    <div class="status-strip"><span>NODE STATUS: <b>ONLINE</b></span><span>${shop.dynamic?.enabled ? "DYNAMIC INVENTORY" : "FIXED INVENTORY"}</span></div>
    <div class="list" data-list>${renderItems()}</div>
  </div></div>`;

  openVenditDialog({
    title: "Vendit",
    content,
    bodyId,
    accent,
    style,
    onRender: (root) => {
      root.querySelector("[data-list]")?.addEventListener("click", async ev => {
        const control = ev.target.closest("[data-inspect]");
        if (!control || control.disabled) return;
        ev.preventDefault();
        const stock = items[Number(control.dataset.inspect)];
        if (!stock) return;
        control.disabled = true;
        try { await openStockPreview(shop, stock, buyer, accent); }
        catch (error) { ui.notifications.warn(error.message || "Item preview unavailable."); }
        finally { control.disabled = false; }
      });
      root.querySelector("[data-list]")?.addEventListener("click", async ev => {
        const button = ev.target.closest(".buy");
        const iStr = button?.getAttribute("data-i"); if (iStr == null || button.disabled) return;
        const i = Number(iStr); const it = items[i]; if (!it) return;
        if (!it.infinite && Number(it.qty||0) <= 0) return ui.notifications.warn(`${it.name} is sold out.`);
        // Lock immediately, then let the GM atomically validate funds + stock + Item delivery.
        button.disabled = true; button.dataset.busy = "1";
        const previous = button.innerHTML; button.innerHTML = `<i class="fas fa-spinner fa-spin"></i> DISPENSING`;
        try{
          const result = await requestVenditPurchase({shopId:shop.id, index:i, itemUuid:it.uuid, buyerUuid:buyer.uuid});
          if (!result?.ok){
            ui.notifications.warn(result?.message || "Purchase failed.");
            button.disabled=false; button.innerHTML=previous; return;
          }
          it.qty = result.qty;
          it.price = result.price;
          it.saleUntil = result.saleUntil;
          it.saleFactor = result.saleFactor;
          it.priceFactor = result.priceFactor;
          const card = button.closest(".product-card");
          const meta = card?.querySelector(".product-meta");
          if (meta){
            const stockText = result.infinite ? "∞ STOCK" : `${Number(result.qty||0)} LEFT`;
            const factor = result.saleUntil ? Number(result.saleFactor || 100) : Number(result.priceFactor || 100);
            const badge = result.saleUntil ? `<span class="badge secondary">${saleNetLabel} ${factor}%</span>` : (it.dynamicManaged && factor !== 100 ? `<span class="badge">MARKET ${factor}%</span>` : "");
            meta.innerHTML = `<span class="price">${Number(result.price||0)} eb</span><span class="stock">${stockText}</span>${badge}`;
          }
          if (!result.infinite && result.qty <= 0){ button.disabled=true; button.innerHTML=`<i class="fas fa-ban"></i> SOLD OUT`; }
          else { button.disabled=false; button.innerHTML=`<i class="fas fa-shopping-cart"></i> BUY`; }
        }catch(error){
          console.error("Vendit | Purchase failed", error); ui.notifications.error("Purchase failed.");
          button.disabled=false; button.innerHTML=previous;
        }finally{ delete button.dataset.busy; }
      });
    }
  });
}

/* -------------------- generated Monk's Active Tiles binder -------------------- */
function binderMacroCommand(){
  return `return game.vendit.run({\n  args: typeof args === "undefined" ? null : args,\n  tile: typeof tile === "undefined" ? null : tile,\n  token: typeof token === "undefined" ? null : token,\n  actor: typeof actor === "undefined" ? null : actor\n});`;
}
async function ensureBinderMacro({repair=false, notify=false}={}){
  if (!game.user?.isGM) return null;
  const activeGM = game.users?.activeGM;
  if (activeGM && activeGM.id !== game.user.id) return game.macros?.getName?.(BINDER_MACRO_NAME) || null;
  let macro = game.macros?.getName?.(BINDER_MACRO_NAME) || game.macros?.getName?.(LEGACY_BINDER_MACRO_NAME) || null;
  const command = binderMacroCommand();
  if (!macro){
    macro = await Macro.create({name:BINDER_MACRO_NAME, type:"script", scope:"global", img:BINDER_MACRO_IMG, command, flags:{[MODULE_ID]:{generatedBinder:true}}});
    if (notify) ui.notifications.info("Vendit Binder macro created.");
    return macro;
  }

  const generated = !!macro.getFlag?.(MODULE_ID, "generatedBinder");
  const canonicalCommand = macro.command === command;
  const canAutoMaintain = generated || canonicalCommand;
  const needsCommand = macro.command !== command || macro.type !== "script" || macro.scope !== "global";
  const needsImage = macro.img !== BINDER_MACRO_IMG;
  const needsFlag = !generated;

  const needsRename = macro.name !== BINDER_MACRO_NAME;
  if (repair || (canAutoMaintain && (needsImage || needsFlag || needsRename))){
    const update = {name:BINDER_MACRO_NAME, img:BINDER_MACRO_IMG, [`flags.${MODULE_ID}.generatedBinder`]:true};
    if (repair || needsCommand){
      update.type = "script";
      update.scope = "global";
      update.command = command;
    }
    await macro.update(update);
    if (notify) ui.notifications.info("Vendit Binder macro repaired.");
  } else if (notify) ui.notifications.info("Vendit Binder macro is already ready.");
  return macro;
}

/* -------------------- public module API -------------------- */
function parseVenditId(input, depth=0){
  if (depth > 8 || input == null) return null;
  const tileId = venditIdFromTile(input?.tile || input?.triggeringTile || input?.origin?.tile || input);
  if (tileId) return String(tileId);

  if (typeof input === "string"){
    const match = input.match(/id\s*=\s*([^,;]+)$/i);
    const value = String(match ? match[1] : input).replace(/[<>"'()\[\]\s]/g, "");
    return value || null;
  }
  if (Array.isArray(input)){
    for (const entry of input){
      const parsed = parseVenditId(entry, depth + 1);
      if (parsed) return parsed;
    }
    return null;
  }
  if (typeof input === "object"){
    const nestedKeys = ["args", "tile", "triggeringTile", "origin", "context"];
    for (const key of nestedKeys){
      if (input[key] == null) continue;
      const parsed = parseVenditId(input[key], depth + 1);
      if (parsed) return parsed;
    }
    if (input.venditId) return parseVenditId(String(input.venditId), depth + 1);
    if (input.id && !getTileDocument(input)) return parseVenditId(String(input.id), depth + 1);
  }
  return null;
}
async function openFromArgs(argsLike){
  const venditId = parseVenditId(argsLike);
  if (venditId){
    const interactionTile = findContextTile(argsLike);
    const interactionToken = findContextToken(argsLike);
    return openShop(venditId, {interactionTile, interactionToken, enforceProximity:!!interactionTile});
  }
  if (!game.user.isGM) return ui.notifications.warn("This Tile is not bound to a Vendit. Ask the GM to configure it.");
  return openAdmin();
}

function exposeApi(){
  const api = {
    version:MODULE_VERSION,
    openManager:openAdmin,
    openOptions,
    openShop,
    openDynamicManager,
    openDynamicConfig,
    openTile:(tile, token=null) => {
      const id = venditIdFromTile(tile);
      return id ? openShop(id, {interactionTile:tile, interactionToken:token, enforceProximity:true}) : ui.notifications.warn("This Tile is not bound to a Vendit.");
    },
    pingLocation:pingVenditLocation,
    run:openFromArgs,
    bindSelectedTile:async (venditId) => {
      const db = await loadAll();
      const shop = db.vendits?.[venditId];
      const tiles = selectedTileDocuments();
      if (!shop) return ui.notifications.warn(`Vendit not found: ${venditId}`);
      if (tiles.length !== 1) return ui.notifications.warn("Select exactly one Tile first.");
      await bindVenditToTile(shop, tiles[0], db);
      await saveAll(db);
      return shop;
    },
    generate:async (venditId, replace=true) => {
      const db = await loadAll();
      const shop = db.vendits?.[venditId];
      if (!shop) return null;
      shop.dynamic ||= defaultDynamicSettings();
      shop.dynamic.enabled = true;
      await fillDynamicStock(shop, {replace, defaults:db.defaults});
      scheduleNextCycle(shop, calendarTimestamp());
      await saveAll(db);
      return shop;
    },
    processCalendar:processCalendarTick,
    ensureBinderMacro,
    getDB:loadAll,
    saveDB:saveAll
  };
  game.vendit = api;
  // Compatibility aliases for older helper macros and console snippets.
  game.venditrun = openFromArgs;
  globalThis.Vendit = api;
}

Hooks.once("init", () => {
  registerSettings();
  console.log(`Vendit | Initializing module v${MODULE_VERSION}`);
});

Hooks.once("ready", async () => {
  bindVenditSocket();
  exposeApi();
  bindCalendarHooks();
  bindAutoTileHook();
  bindCitiNetButtons();
  try{ await ensureBinderMacro(); }catch(error){ console.warn("Vendit | Could not auto-create Binder macro", error); }
  console.log(`Vendit | Ready v${MODULE_VERSION}. API available at game.vendit`);
});

Hooks.on("deleteTile", async (tile, _options, userId) => {
  if (!game.user?.isGM || userId !== game.user.id) return;
  const tileUuid = String(tile?.uuid || "");
  if (!tileUuid) return;
  try {
    const db = await loadAll();
    let changed = false;
    for (const shop of Object.values(db.vendits || {})) {
      if (String(shop.tileUuid || "") === tileUuid) {
        shop.tileUuid = "";
        changed = true;
      }
    }
    if (changed) await saveAll(db);
  } catch (err) { console.warn("Vendit | Could not clean deleted Tile binding", err); }
});

Hooks.on("getSceneControlButtons", (controls) => {
  if (!game.user?.isGM) return;
  if (Array.isArray(controls)) {
    const target = controls.find(c => c.name === "token");
    if (!target) return;
    target.tools ||= [];
    if (target.tools.some(t => t.name === "vendit-manager")) return;
    target.tools.push({
      name: "vendit-manager",
      title: "Vendit Manager",
      icon: "fas fa-store",
      button: true,
      visible: true,
      onClick: () => openAdmin()
    });
    return;
  }
  const target = controls.tokens ?? controls.token;
  if (!target) return;
  target.tools ||= {};
  if (target.tools["vendit-manager"]) return;
  target.tools["vendit-manager"] = {
    name: "vendit-manager",
    title: "Vendit Manager",
    icon: "fas fa-store",
    button: true,
    visible: true,
    onChange: () => openAdmin()
  };
});
