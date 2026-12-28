(function () {
'use strict';

var CFG = window.APP_CONFIG || {};
var MAXLEN = 2000;               // 메시지 최대 길이
var PAGE = 30;                   // 한 번에 불러오는 메시지 수
var DOM_CAP = 300;               // 화면에 유지하는 최대 말풍선 수
var MAX_IMG = 10 * 1024 * 1024;  // 사진 최대 크기
var BUCKET = 'chat-images';
var AUDIO_BUCKET = 'chat-audio';
var MAX_AUDIO = 10 * 1024 * 1024;
var MAX_RECORD_MS = 30 * 1000;
var AUDIO_EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'mp4', 'audio/mpeg': 'mp3' };
var PHOTO_CLEANUP_ROOM_ID = 'a740e2d9-ed28-40ef-aefb-74e313917b21';
var EXT = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif' };
var COLS = 'id,seq,conversation_id,sender_id,content,message_type,storage_path,mime_type,file_size,created_at,reply_to,reply_sender_id,reply_preview,mention_user_ids';
var UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

var $ = function (id) { return document.getElementById(id); };
var noop = function () {};

/* ---------- LocalStorage (내 프로필 캐시만) ---------- */
function lget(k, d) { try { var v = localStorage.getItem(k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } }
function lset(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }
var themeExplicit = false, themeMedia = null;
function applyTheme(theme) {
  var next = theme === 'dark' ? 'dark' : 'light';
  document.documentElement.dataset.theme = next;
  ['themeSide', 'themeChat'].forEach(function (id) {
    var button = $(id);
    if (!button) return;
    var toDark = next !== 'dark';
    button.textContent = toDark ? '☾' : '☀';
    button.setAttribute('aria-label', toDark ? '다크 모드로 전환' : '라이트 모드로 전환');
    button.title = toDark ? '다크 모드로 전환' : '라이트 모드로 전환';
  });
}
function toggleTheme() {
  var next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
  themeExplicit = true;
  lset('sdjchat_theme', next);
  applyTheme(next);
}
function initTheme() {
  var saved = lget('sdjchat_theme', null);
  themeExplicit = saved === 'light' || saved === 'dark';
  themeMedia = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  applyTheme(themeExplicit ? saved : (themeMedia && themeMedia.matches ? 'dark' : 'light'));
  if (themeMedia) {
    var onSystemTheme = function (event) {
      if (!themeExplicit) applyTheme(event.matches ? 'dark' : 'light');
    };
    if (themeMedia.addEventListener) themeMedia.addEventListener('change', onSystemTheme);
    else if (themeMedia.addListener) themeMedia.addListener(onSystemTheme);
  }
}
function skeletonBlock(cls) { return el('span', 'skeleton-block' + (cls ? ' ' + cls : '')); }
// 실제 말풍선과 같은 클래스(.m/.col/.b)를 그대로 써서, 메시지가 도착해도 위치와 간격이 바뀌지 않는다.
// [내 메시지 여부, 너비(px), 줄 수]
var SKELETON_ROWS = [[0, 148, 1], [0, 236, 2], [1, 124, 1], [0, 92, 1], [1, 208, 1], [0, 264, 1], [0, 116, 1], [1, 78, 1], [0, 188, 2], [1, 160, 1]];
function makeMessageSkeleton(spec, named) {
  var mine = !!spec[0];
  var row = el('div', 'm skeleton-message' + (mine ? ' me' : ''));
  var col = el('div', 'col');
  if (!mine && named) col.appendChild(skeletonBlock('skeleton-name'));
  var bubble = el('div', 'b skeleton-bubble');
  bubble.style.width = spec[1] + 'px';
  bubble.style.height = (12 + 21 * spec[2]) + 'px';
  col.appendChild(bubble);
  col.appendChild(el('div', 'skeleton-actions'));
  row.appendChild(col);
  return row;
}
function makeSkeletonGroup(cls, count, named) {
  var wrap = el('div', cls);
  wrap.setAttribute('aria-hidden', 'true');
  for (var i = 0; i < count; i++) wrap.appendChild(makeMessageSkeleton(SKELETON_ROWS[i % SKELETON_ROWS.length], named));
  return wrap;
}
function showMessageSkeleton(named) {
  msEl.setAttribute('aria-busy', 'true');
  // 화면 높이만큼만 만든다. 아래쪽부터 채워지므로 실제 대화와 같은 자리에 보인다.
  var count = Math.min(16, Math.ceil((msEl.clientHeight || 600) / 74) + 1);
  msEl.replaceChildren(makeSkeletonGroup('message-skeletons', count, named));
}
function makeOlderSkeleton(named) { return makeSkeletonGroup('older-skeleton', 2, named); }
function removeSkeleton(node) { if (node && node.parentNode) node.parentNode.removeChild(node); }
function setButtonBusy(button, busy) {
  if (!button) return;
  button.classList.toggle('is-loading', !!busy);
  button.setAttribute('aria-busy', busy ? 'true' : 'false');
}

/* ---------- 상태 ---------- */
var sb = null, me = null, chan = null, presenceChan = null, netOk = false;
var onlineUsers = new Set();
var convs = new Map();           // 내가 참여 중인 대화방
var openRooms = [];             // 전체 공개 오픈채팅 목록
var reqs = [];                   // 받은 친구 요청 [{id,name,code}]
var active = null;               // 열려 있는 대화방 id
var shown = new Map();           // 화면에 있는 메시지 id -> entry
var outbox = new Map();          // 전송 중/실패 메시지 (메모리)
var urls = new Map();            // 이미지 Signed URL 캐시
var audioUrls = new Map();       // 음성 Signed URL 캐시
var replyTargetsById = new Map(); // 답글 원본 메시지 캐시
var linkPreviewPending = new Map();
var linkPreviewCache = lget('sdjchat_link_preview_cache', {});
var loadTok = 0, firstLoading = false, queued = [], hasMore = false, loadingOld = false, stick = true;
var pendingOpen = null, panelOpen = false;
var msEl, inp;
var voiceRecorder = null, voiceStream = null, voiceParts = [], voiceMime = '', voiceStartedAt = 0, voiceTimer = null, voiceLimitTimer = null, voiceCancelled = false, voiceStarting = false, voiceConversationId = null;
var reactionsByMessage = new Map(), replyTarget = null;
var conversationPins = [], conversationEvents = [], loadedEventIds = new Set();
var openPicker = null;            // 열려 있는 이모지 선택창 {box, btn}
var REACTION_EMOJIS = ['👍','❤️','😂','😮','😢','🎉','😡'];
var adminIds = new Set();
var listSections = { friends: true, openRooms: true };

function el(tag, cls, text) {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
}
function uuid() {
  if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
  var b = crypto.getRandomValues(new Uint8Array(16));
  b[6] = (b[6] & 15) | 64; b[8] = (b[8] & 63) | 128;
  var h = Array.prototype.map.call(b, function (x) { return ('0' + x.toString(16)).slice(-2); }).join('');
  return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
}
function fmt(ts) {
  var d = new Date(ts), n = new Date();
  var hm = ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2);
  return d.toDateString() === n.toDateString() ? hm : (d.getMonth() + 1) + '/' + d.getDate() + ' ' + hm;
}
function isMobile() { return window.matchMedia('(max-width:700px)').matches; }
function viewing(id) { return active === id && !document.hidden && document.hasFocus(); }
function msgOf(e) { return String((e && e.message) || e || ''); }

/* ---------- 대화방 헬퍼 ---------- */
function otherOf(c) {
  var o = null;
  c.members.forEach(function (m) { if (!o && m.id !== me.id) o = m; });
  return o;
}
function activeMembers(c) {
  var a = [];
  c.members.forEach(function (m) { if (!m.left) a.push(m); });
  return a;
}
function convName(c) {
  if (c.type === 'open' || c.type === 'group') return c.name;
  var o = otherOf(c);
  return o ? o.name : '알 수 없음';
}
function nameOf(c, uid) {
  var m = c && c.members.get(uid);
  return m ? m.name : '알 수 없음';
}
function isAdmin() { return !!(me && adminIds.has(me.id)); }
function setAdminName(node, uid, name) {
  node.replaceChildren(document.createTextNode(name || '알 수 없음'));
  if (uid && adminIds.has(uid)) {
    var crown = new Image();
    crown.className = 'admin-crown';
    crown.src = '/admin-crown.svg';
    crown.alt = '관리자';
    crown.title = '관리자';
    node.appendChild(crown);
  }
}
function ts(x) { return x ? new Date(x).getTime() || 0 : 0; }

/* ---------- 화면: 목록 ---------- */
var fre = {};                    // 대화방 id -> {li, bd}
var rendT = null;
function scheduleRender() { if (!rendT) rendT = setTimeout(function () { rendT = null; renderLists(); }, 60); }
function sortedConvs(type) {
  return Array.from(convs.values()).filter(function (c) { return c.type === type; }).sort(function (a, b) {
    return (ts(b.lastAt) - ts(a.lastAt)) || convName(a).localeCompare(convName(b));
  });
}
function convItem(c) {
  var li = el('li', 'fr' + (active === c.id ? ' sel' : ''));
  var info = el('div', 'info');
  var o = otherOf(c);
  var friendName = el('div', 'nm');
  setAdminName(friendName, o ? o.id : null, convName(c));
  info.appendChild(friendName);
  var online = !!(o && onlineUsers.has(o.id));
  info.appendChild(el('div', 'presence-status ' + (online ? 'online' : 'offline'), online ? '온라인' : '오프라인'));
  info.appendChild(el('div', 'c', o ? o.code : ''));
  var bd = el('span', 'bd');
  li.appendChild(info);
  li.appendChild(bd);
  var x = el('button', 'x', '×'); x.type = 'button'; x.title = '친구 삭제';
  x.addEventListener('click', function (e) { e.stopPropagation(); removeFriend(c); });
  li.appendChild(x);
  li.addEventListener('click', function () { openChat(c.id); });
  fre[c.id] = { li: li, bd: bd };
  paintBadge(c);
  return li;
}
function codeRoomItem(c) {
  var li = el('li', 'fr' + (active === c.id ? ' sel' : ''));
  var info = el('div', 'info');
  info.appendChild(el('div', 'nm', c.name));
  info.appendChild(el('div', 'c', '코드 ' + c.room_code + ' · ' + activeMembers(c).length + '명' + (c.owner === me.id ? ' · 방장' : '')));
  var bd = el('span', 'bd');
  li.appendChild(info);
  li.appendChild(bd);
  li.addEventListener('click', function () { openChat(c.id); });
  fre[c.id] = { li: li, bd: bd };
  paintBadge(c);
  return li;
}
function openRoomItem(room, index) {
  var c = convs.get(room.id), joined = !!c;
  var hot = index === 0 && Number(room.recent_messages) > 0;
  var li = el('li', 'fr open-room' + (active === room.id ? ' sel' : '') + (hot ? ' hot' : ''));
  var info = el('div', 'info');
  info.appendChild(el('div', 'nm', room.name));
  var detail = Number(room.member_count || 0) + '명 · 최근 24시간 메시지 ' + Number(room.recent_messages || 0) + '개';
  info.appendChild(el('div', 'c', detail));
  var bd = el('span', 'bd');
  bd.hidden = !joined || !c.unread;
  if (joined && c.unread) bd.textContent = c.unread > 99 ? '99+' : c.unread;
  li.appendChild(info);
  li.appendChild(bd);
  li.appendChild(el('span', 'join-state', joined ? '참여 중' : '참가'));
  li.addEventListener('click', function () {
    if (joined) openChat(room.id);
    else joinOpenRoom(room.id, li);
  });
  fre[room.id] = { li: li, bd: bd };
  return li;
}
function applyListSection(key) {
  var heading = key === 'friends' ? $('fh') : $('rh');
  var list = key === 'friends' ? $('fl') : $('rl');
  var expanded = !!listSections[key];
  list.hidden = !expanded;
  heading.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  var arrow = heading.querySelector('.section-arrow');
  if (arrow) arrow.textContent = expanded ? '⌄' : '›';
}
function toggleListSection(key) {
  listSections[key] = !listSections[key];
  applyListSection(key);
}
function renderOpenRooms() {
  var frag = document.createDocumentFragment();
  openRooms.forEach(function (room, index) { frag.appendChild(openRoomItem(room, index)); });
  $('rl').replaceChildren(frag);
  $('rh').hidden = !openRooms.length;
  applyListSection('openRooms');
}
function renderLists() {
  fre = {};
  var f = document.createDocumentFragment(), g = document.createDocumentFragment();
  sortedConvs('direct').forEach(function (c) { f.appendChild(convItem(c)); });
  sortedConvs('group').forEach(function (c) { g.appendChild(codeRoomItem(c)); });
  $('fl').replaceChildren(f);
  $('cl').replaceChildren(g);
  $('ch').hidden = !g.childNodes.length;
  applyListSection('friends');
  renderOpenRooms();
  updateTitle();
}
function paintBadge(c) {
  var e = fre[c.id];
  if (e) { e.bd.textContent = c.unread > 99 ? '99+' : c.unread; e.bd.hidden = !c.unread; }
}
function setBadge(c) { paintBadge(c); updateTitle(); }
function bumpConv(c) {            // 새 메시지가 온 방만 맨 위로 옮긴다 (목록 전체를 다시 그리지 않는다)
  if (c.type === 'open') return;  // 오픈채팅 순서는 서버가 정한다
  var e = fre[c.id], list = e && e.li.parentNode;
  if (list && list.firstChild !== e.li) list.insertBefore(e.li, list.firstChild);
}
function updateTitle() {
  var n = 0;
  convs.forEach(function (c) { n += c.unread || 0; });
  document.title = (n ? '(' + (n > 99 ? '99+' : n) + ') ' : '') + '서고챗';
}
function renderReqs() {
  $('rq').hidden = !reqs.length;
  var frag = document.createDocumentFragment();
  reqs.forEach(function (r) {
    var li = document.createElement('li');
    var ok = el('button', 'pri', '수락'), no = el('button', null, '거절');
    ok.type = 'button'; no.type = 'button';
    ok.addEventListener('click', function () { answerReq(r, true); });
    no.addEventListener('click', function () { answerReq(r, false); });
    li.appendChild(el('div', 'nm', r.name + ' (' + r.code + ')'));
    li.appendChild(ok); li.appendChild(no);
    frag.appendChild(li);
  });
  $('rql').replaceChildren(frag);
}
function setNet(ok, text) {
  netOk = ok;
  $('nd').className = 'dot' + (ok ? ' on' : '');
  $('nt').textContent = text || (ok ? '서버 연결됨' : '서버 연결 끊김');
}

/* ---------- 데이터 로딩 ---------- */
var loadP = null, again = false, rlT = null, failN = 0, pendingRead = null;
var lastLoadAt = 0;
function scheduleReload() { clearTimeout(rlT); rlT = setTimeout(reload, 300); }
function reload() {
  if (loadP) { again = true; return loadP; }
  loadP = (async function () {
    do {
      again = false;
      try { await loadAll(); failN = 0; }
      catch (e) {
        failN++;
        setNet(false, '데이터를 불러오지 못했습니다');
        clearTimeout(rlT); rlT = setTimeout(reload, Math.min(30000, 2000 * failN));
        break;
      }
    } while (again);
    loadP = null;
  })();
  return loadP;
}
async function loadAll() {
  // 서로 의존하지 않는 요청은 한 번에 보낸다. (이전: 순서대로 3단계 → 지금: 2단계)
  var first = await Promise.all([
    sb.rpc('list_admin_ids'),
    sb.from('conversation_members')
      .select('conversation_id,conversations(id,type,name,owner_id,room_code)')
      .eq('user_id', me.id).is('left_at', null),
    sb.from('friendships').select('id,requester:profiles!friendships_requester_id_fkey(username,user_code)')
      .eq('receiver_id', me.id).eq('status', 'pending').order('created_at'),
    sb.rpc('conversation_summary'),
    sb.rpc('list_open_rooms')
  ]);
  for (var i = 0; i < first.length; i++) if (first[i].error) throw first[i].error;
  adminIds = new Set((first[0].data || []).map(String));

  var mine;
  if (isAdmin()) {
    var allRooms = await sb.rpc('admin_list_conversations');
    if (allRooms.error) throw allRooms.error;
    mine = (allRooms.data || []).map(function (c) {
      return { conversation_id: c.id, conversations: c };
    });
  } else mine = first[1].data.filter(function (x) { return x.conversations; });

  var ids = mine.map(function (x) { return x.conversation_id; });
  var members = ids.length
    ? await sb.from('conversation_members').select('conversation_id,user_id,last_read_seq,left_at,profiles(username,user_code)').in('conversation_id', ids)
    : { data: [] };
  if (members.error) throw members.error;
  var res = [members, first[2], first[3], first[4]];
  setAdminName($('myn'), me.id, me.name);

  var next = new Map();
  mine.forEach(function (row) {
    var c = row.conversations;
    next.set(c.id, { id: c.id, type: c.type, name: c.name, owner: c.owner_id, room_code: c.room_code, members: new Map(), unread: 0, lastAt: null });
  });
  res[0].data.forEach(function (m) {
    var c = next.get(m.conversation_id);
    if (!c) return;
    var p = m.profiles || {};
    c.members.set(m.user_id, { id: m.user_id, name: p.username || '알 수 없음', code: p.user_code || '', seq: Number(m.last_read_seq) || 0, left: !!m.left_at });
  });
  (res[2].data || []).forEach(function (s) {
    var c = next.get(s.conversation_id);
    if (c) { c.unread = Number(s.unread) || 0; c.lastAt = s.last_message_at; }
  });
  convs = next;
  openRooms = res[3].data || [];
  reqs = (res[1].data || []).map(function (r) {
    return { id: r.id, name: r.requester ? r.requester.username : '알 수 없음', code: r.requester ? r.requester.user_code : '' };
  });

  lastLoadAt = Date.now(); listDirty = false;
  setNet(true);
  if ($('listSkeleton')) $('listSkeleton').hidden = true;
  if (active && !convs.has(active)) showList();
  renderLists(); renderReqs();
  if (active) { updateHeader(); refreshNames(); refreshNums(); if (panelOpen) renderPanel(); scheduleRead(); }
  if (pendingOpen && convs.has(pendingOpen)) { var id = pendingOpen; pendingOpen = null; if (active !== id) openChat(id); }
}

/* ---------- 화면: 채팅 ---------- */
function hint(t) {
  var h = $('hint'); h.textContent = t || '';
  clearTimeout(hint._t);
  if (t) hint._t = setTimeout(function () { h.textContent = ''; }, 3500);
}
function updateHeader() {
  var c = convs.get(active);
  if (!c) return;
  if (c.type === 'direct') { var peer = otherOf(c); setAdminName($('cn'), peer ? peer.id : null, convName(c)); }
  else $('cn').textContent = convName(c);
  $('rph').hidden = !(c.id === PHOTO_CLEANUP_ROOM_ID && c.owner === me.id);
  if (c.type === 'open' || c.type === 'group') {
    var o = c.members.get(c.owner);
    var kind = c.type === 'open' ? '오픈채팅' : '6자리 코드방';
    $('cs').textContent = kind + ' · 참여 ' + activeMembers(c).length + '명' +
      (c.type === 'group' ? ' · 코드 ' + c.room_code : '') + (o ? ' · 방장 ' + o.name : '');
  } else {
    var p = otherOf(c);
    $('cs').textContent = p ? '개인 DM · 코드 ' + p.code : '개인 DM';
  }
}
function renderPanel() {
  var c = convs.get(active), box = $('pl');
  if (!c || c.type === 'direct') { box.hidden = true; return; }
  var members = activeMembers(c);
  var head = el('div', 'pc', '참여자 ' + members.length + '명');
  if (c.type === 'group' && c.room_code) {
    head.appendChild(document.createTextNode(' · 방 코드 '));
    head.appendChild(el('b', null, c.room_code));
    var copy = el('button', null, '복사'); copy.type = 'button';
    copy.addEventListener('click', function () { copyText(c.room_code, copy); });
    head.appendChild(copy);
  }
  var ul = document.createElement('ul');
  members.forEach(function (m) {
    var li = el('li', null, m.name + (m.id === me.id ? ' (나)' : ''));
    var memberName = el('span', 'member-name');
    setAdminName(memberName, m.id, m.name + (m.id === me.id ? ' (나)' : ''));
    li.replaceChildren(memberName);
    if (m.id === c.owner) li.appendChild(el('span', 'own', '방장'));
    if ((isAdmin() || c.owner === me.id) && m.id !== me.id && !adminIds.has(m.id)) {
      var kick = el('button', 'kick-member', '강퇴');
      kick.type = 'button';
      kick.addEventListener('click', function () { kickMember(c.id, m.id, m.name); });
      li.appendChild(kick);
    }
    ul.appendChild(li);
  });
  box.replaceChildren(head, ul);
}
function releaseSentBlobs() {     // 이미 전송된 사진의 원본(최대 10MB)을 메모리에서 놓아준다
  shown.forEach(function (en) {
    var m = en.m;
    if (m._blob && !outbox.has(m.id)) { URL.revokeObjectURL(m._blob); m._blob = null; }
  });
}
function toBottom() { msEl.scrollTop = msEl.scrollHeight; }
function firstSeqEntry() {
  for (var e = msEl.firstElementChild; e; e = e.nextElementSibling) if (e.dataset.seq) return e;
  return null;
}
function showList() {
  releaseSentBlobs();
  active = null; loadTok++; firstLoading = false; queued = [];
  $('app').dataset.v = 'list';
  $('chat').hidden = true;
  $('empty').hidden = false;
  document.querySelectorAll('.fr.sel').forEach(function (e) { e.classList.remove('sel'); });
}
function openChat(id) {
  var c = convs.get(id);
  if (!c) return;
  var prev = active;
  active = id; panelOpen = false;
  if (prev && fre[prev]) fre[prev].li.classList.remove('sel');
  if (fre[id]) fre[id].li.classList.add('sel');
  if (isMobile() && !(history.state && history.state.chat)) history.pushState({ chat: 1 }, '');
  $('app').dataset.v = 'chat';
  $('empty').hidden = true;
  $('chat').hidden = false;
  $('pl').hidden = true;
  clearReplyInput(); hideMentionMenu();
  reactionsByMessage = new Map();
  replyTargetsById = new Map();
  var isRoom = c.type === 'open' || c.type === 'group';
  $('pb').hidden = !isRoom;
  $('lv').hidden = !isRoom && !isAdmin();
  $('rnm').hidden = !isRoom || (c.owner !== me.id && !isAdmin());
  $('lv').textContent = c.type === 'direct' ? '대화 삭제' : ((c.owner === me.id || isAdmin()) ? '방 삭제' : '나가기');
  updateHeader();
  hint('');
  releaseSentBlobs();
  shown = new Map(); queued = []; openPicker = null;
  conversationPins = []; conversationEvents = [];
  loadedEventIds = new Set();
  showMessageSkeleton(isRoom);
  $('pins').replaceChildren();     // 고정 메시지가 없는 방이 많으므로 미리 자리를 잡지 않는다 (화면 밀림 방지)
  $('pins').hidden = true;
  hasMore = false; stick = true; firstLoading = true;
  var token = ++loadTok;
  loadLatest(id, token);
  loadPins(id, token);
  loadConversationEvents(id, token);
  if (!isMobile()) inp.focus();
}
async function loadLatest(id, tok) {
  var r = await sb.from('messages').select(COLS).eq('conversation_id', id).order('seq', { ascending: false }).limit(PAGE);
  if (tok !== loadTok) return;
  if (r.error) {
    hint('메시지를 불러오지 못했습니다. 다시 시도합니다.');
    setTimeout(function () { if (tok === loadTok) loadLatest(id, tok); }, 3000);
    return;
  }
  var full = r.data.length === PAGE;
  var arr = r.data.reverse();
  // 글자부터 바로 그리고, 사진 주소·답글 원본·반응은 동시에 불러와 채운다.
  hydrate(arr).then(function () { if (tok === loadTok) { refreshQuotes(arr); if (stick) toBottom(); } });
  var frag = document.createDocumentFragment();
  arr.forEach(function (m) { if (!shown.has(m.id)) frag.appendChild(addEntry(m)); });
  msEl.replaceChildren(frag);
  msEl.setAttribute('aria-busy', 'false');
  if (!arr.length) msEl.appendChild(el('div', 'chat-empty', '아직 대화가 없습니다. 첫 메시지를 보내 보세요.'));
  hasMore = full;
  firstLoading = false;
  var q = queued; queued = [];
  q.forEach(appendMsg);
  outbox.forEach(function (m) { if (m.conversation_id === id) appendMsg(m); });   // 아직 못 보낸 메시지도 다시 표시
  msEl.scrollTop = msEl.scrollHeight; stick = true;
  renderEvents();
  if (conversationPins.length) shown.forEach(updatePinButton);
  toBottom();
  scheduleRead();
  var current = convs.get(id);
  // 방에서는 첫 진입 시 최근 30개만 보여 주고, 위쪽 과거 기록은 사용자가 직접 올릴 때만 조회한다.
  if (hasMore && msEl.scrollHeight <= msEl.clientHeight && (!current || current.type === 'direct')) loadOlder();
}
function hydrate(arr) { return Promise.all([signMany(arr), loadReplyTargets(arr), loadReactions(arr)]); }
async function loadOlder() {
  if (loadingOld || !hasMore || firstLoading || !active) return;
  var first = firstSeqEntry(), fs = first && Number(first.dataset.seq);
  if (!fs) return;
  loadingOld = true;
  var id = active, tok = loadTok;
  var current = convs.get(id);
  var skeleton = makeOlderSkeleton(!!current && current.type !== 'direct');
  msEl.insertBefore(skeleton, msEl.firstChild);
  var r = await sb.from('messages').select(COLS).eq('conversation_id', id).lt('seq', fs).order('seq', { ascending: false }).limit(PAGE);
  if (!r.error) await hydrate(r.data);
  removeSkeleton(skeleton);
  loadingOld = false;
  if (tok !== loadTok) return;
  if (r.error) { hint('이전 메시지를 불러오지 못했습니다.'); return; }
  hasMore = r.data.length === PAGE;
  var arr = r.data.reverse();
  var h = msEl.scrollHeight, t = msEl.scrollTop;
  var frag = document.createDocumentFragment();
  arr.forEach(function (m) { if (!shown.has(m.id)) frag.appendChild(addEntry(m)); });
  msEl.insertBefore(frag, msEl.firstChild);
  renderEvents();
  msEl.scrollTop = t + (msEl.scrollHeight - h);
  if (hasMore && msEl.scrollHeight <= msEl.clientHeight) loadOlder();
}

/* 말풍선 */
function unreadOf(m) {            // 이 메시지를 아직 읽지 않은 참여자 수 (발신자·나간 사람 제외)
  if (m.seq == null) return 0;
  var c = convs.get(m.conversation_id), n = 0;
  if (!c) return 0;
  c.members.forEach(function (mm) { if (!mm.left && mm.id !== m.sender_id && mm.seq < m.seq) n++; });
  return n;
}
function loadReactions(messages) {
  var ids = (messages || []).map(function (m) { return m.id; }).filter(Boolean);
  if (!ids.length) return Promise.resolve();
  return sb.from('message_reactions').select('message_id,user_id,emoji').in('message_id', ids)
    .then(function (res) {
      if (res.error) return;
      ids.forEach(function (id) { reactionsByMessage.set(id, []); });
      (res.data || []).forEach(function (x) {
        var list = reactionsByMessage.get(x.message_id) || [];
        list.push(x);
        reactionsByMessage.set(x.message_id, list);
      });
      ids.forEach(function (id) {
        var en = shown.get(id);
        if (en) renderReactionBar(en);
      });
    });
}
function applyReaction(row, added) {   // 바뀐 반응 하나만 반영한다 (서버에 다시 묻지 않는다)
  var list = (reactionsByMessage.get(row.message_id) || []).filter(function (x) {
    return x.user_id !== row.user_id || x.emoji !== row.emoji;
  });
  if (added) list.push({ message_id: row.message_id, user_id: row.user_id, emoji: row.emoji });
  reactionsByMessage.set(row.message_id, list);
  var en = shown.get(row.message_id);
  if (!en) return;
  renderReactionBar(en);
  if (stick) toBottom();
}
function renderReactionBar(en) {
  if (!en || !en.reactionRow) return;
  var list = reactionsByMessage.get(en.m.id) || [];
  en.reactionRow.replaceChildren();
  REACTION_EMOJIS.forEach(function (emoji) {
    var matches = list.filter(function (x) { return x.emoji === emoji; });
    if (!matches.length) return;
    var own = matches.some(function (x) { return x.user_id === me.id; });
    var b = el('button', 'reaction-chip' + (own ? ' selected' : ''), emoji + ' ' + matches.length);
    b.type = 'button'; b.title = emoji + ' 반응';
    b.addEventListener('click', function () { toggleReaction(en, emoji); });
    en.reactionRow.appendChild(b);
  });
  en.reactionRow.hidden = !en.reactionRow.childElementCount;
}
async function toggleReaction(en, emoji) {
  if (!en || en.reactionBusy || !active) return;
  en.reactionBusy = true;
  var m = en.m, current = reactionsByMessage.get(m.id) || [];
  var exists = current.some(function (x) { return x.user_id === me.id && x.emoji === emoji; });
  var result = exists
    ? await sb.from('message_reactions').delete().eq('message_id', m.id).eq('user_id', me.id).eq('emoji', emoji)
    : await sb.from('message_reactions').insert({ conversation_id: m.conversation_id, message_id: m.id, user_id: me.id, emoji: emoji });
  en.reactionBusy = false;
  if (result.error && result.error.code !== '23505') { hint('이모지 반응을 저장하지 못했습니다.'); return; }
  applyReaction({ message_id: m.id, user_id: me.id, emoji: emoji }, !exists);
}
function renderMessageText(target, m, c) {
  var content = String(m.content || ''), ids = new Set(m.mention_user_ids || []);
  var re = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+|@[가-힣0-9]{1,12})/gi;
  var last = 0, match;
  while ((match = re.exec(content))) {
    var token = match[0];
    target.appendChild(document.createTextNode(content.slice(last, match.index)));
    if (/^(https?:\/\/|www\.)/i.test(token)) {
      var display = token, suffix = '';
      while (/[.,!?;:)\]}，。！？、]$/.test(display)) {
        suffix = display.slice(-1) + suffix;
        display = display.slice(0, -1);
      }
      try {
        var parsed = new URL(/^www\./i.test(display) ? 'https://' + display : display);
        if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
          var link = el('a', 'message-link', display);
          link.href = parsed.href;
          link.target = '_blank';
          link.rel = 'noopener noreferrer';
          link.referrerPolicy = 'no-referrer';
          target.appendChild(link);
        } else target.appendChild(document.createTextNode(display));
      } catch (e) {
        target.appendChild(document.createTextNode(display));
      }
      if (suffix) target.appendChild(document.createTextNode(suffix));
    } else {
      var member = null;
      if (c && ids.size) c.members.forEach(function (x) {
        if (!member && !x.left && x.name === token.slice(1) && ids.has(x.id)) member = x;
      });
      target.appendChild(member ? el('span', 'mention', token) : document.createTextNode(token));
    }
    last = match.index + token.length;
  }
  target.appendChild(document.createTextNode(content.slice(last)));
}
function firstMessageLink(content) {
  var match = /(https?:\/\/[^\s<>"']+|www\.[^\s<>"']+)/i.exec(String(content || ''));
  if (!match) return null;
  var raw = match[0];
  while (/[.,!?;:)\]}，。！？、]$/.test(raw)) raw = raw.slice(0, -1);
  try {
    var url = new URL(/^www\./i.test(raw) ? 'https://' + raw : raw);
    if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
    var host = url.hostname.toLowerCase();
    if (!host || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local') || host.endsWith('.internal') || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
    url.hash = '';
    return url.href;
  } catch (e) { return null; }
}
function saveLinkPreviewCache() {
  var keys = Object.keys(linkPreviewCache);
  if (keys.length > 60) {
    keys.sort(function (a, b) { return (linkPreviewCache[a].savedAt || 0) - (linkPreviewCache[b].savedAt || 0); });
    keys.slice(0, keys.length - 60).forEach(function (key) { delete linkPreviewCache[key]; });
  }
  lset('sdjchat_link_preview_cache', linkPreviewCache);
}
function getLinkPreview(url) {
  var cached = linkPreviewCache[url];
  if (cached && cached.expiresAt > Date.now()) return Promise.resolve(cached.data || null);
  if (linkPreviewPending.has(url)) return linkPreviewPending.get(url);
  var request = fetch('/api/link-preview?url=' + encodeURIComponent(url), {
      method: 'GET', credentials: 'same-origin'
    }).then(function (response) {
      if (!response.ok) throw new Error('preview_http_' + response.status);
      return response.json();
    }).then(function (data) {
      if (!data || data.error) throw new Error('preview_unavailable');
      var image = data.image;
      if (image) {
        try {
          var imageUrl = new URL(image);
          if (imageUrl.protocol !== 'https:' && imageUrl.protocol !== 'http:') image = '';
          else image = imageUrl.href;
        } catch (e) { image = ''; }
      }
      var result = {
        title: String(data.title || ''),
        description: String(data.description || ''),
        publisher: String(data.publisher || ''),
        image: image || ''
      };
      linkPreviewCache[url] = { data: result, savedAt: Date.now(), expiresAt: Date.now() + 7 * 86400000 };
      saveLinkPreviewCache();
      return result;
    }).catch(function () {
      linkPreviewCache[url] = { data: null, savedAt: Date.now(), expiresAt: Date.now() + 10 * 60 * 1000 };
      saveLinkPreviewCache();
      return null;
    }).then(function (result) {
      linkPreviewPending.delete(url);
      return result;
    });
  linkPreviewPending.set(url, request);
  return request;
}
function renderLinkPreview(container, message) {
  if (!message || message.message_type !== 'text') return;
  var url = firstMessageLink(message.content);
  if (!url) return;
  var parsed = new URL(url);
  var card = el('a', 'link-preview');
  card.href = url; card.target = '_blank';
  card.rel = 'noopener noreferrer nofollow';
  card.referrerPolicy = 'no-referrer';
  var image = new Image();
  image.className = 'link-preview-image';
  image.alt = ''; image.loading = 'lazy'; image.decoding = 'async';
  image.hidden = true;
  var imageSkeleton = skeletonBlock('link-preview-image-skeleton');
  var body = el('span', 'link-preview-body');
  var title = skeletonBlock('link-preview-title-skeleton');
  var description = skeletonBlock('link-preview-description-skeleton');
  var domain = el('span', 'link-preview-domain', parsed.hostname);
  body.appendChild(title); body.appendChild(description); body.appendChild(domain);
  card.appendChild(imageSkeleton); card.appendChild(image); card.appendChild(body);
  card.setAttribute('aria-busy', 'true');
  container.appendChild(card);
  getLinkPreview(url).then(function (data) {
    if (!card.isConnected) return;
    title.classList.remove('skeleton-block', 'link-preview-title-skeleton');
    description.classList.remove('skeleton-block', 'link-preview-description-skeleton');
    removeSkeleton(imageSkeleton);
    if (data) {
      title.textContent = data.title || parsed.hostname;
      description.textContent = data.description || url;
      domain.textContent = data.publisher || parsed.hostname;
      if (data.image) {
        image.src = data.image; image.hidden = false;
        image.addEventListener('error', function () { image.hidden = true; }, { once: true });
      }
    } else {
      title.textContent = parsed.hostname;
      description.textContent = '링크를 열어 미리보기 확인';
      domain.textContent = url;
    }
    card.setAttribute('aria-busy', 'false');
    if (stick) toBottom();
  });
}
async function loadReplyTargets(messages) {
  var list = (messages || []).filter(function (m) { return m && m.reply_to && !m._replyTarget; });
  if (!list.length) return;
  var conversationId = list[0].conversation_id;
  var ids = [];
  list.forEach(function (m) {
    if (m.conversation_id === conversationId && !replyTargetsById.has(m.reply_to) && ids.indexOf(m.reply_to) < 0) ids.push(m.reply_to);
  });
  if (!ids.length) return;
  var r = await sb.from('messages')
    .select('id,seq,conversation_id,sender_id,content,message_type,storage_path,mime_type,file_size,created_at')
    .eq('conversation_id', conversationId).in('id', ids);
  if (r.error || !r.data) return;
  (r.data || []).forEach(function (m) { replyTargetsById.set(m.id, m); });
  await signMany(r.data);
}
function replyMediaSource(message) {
  if (!message) return '';
  if (message.message_type === 'gif') return isGiphyMediaUrl(message.content) ? message.content : '';
  if (message.message_type === 'image') return message._blob || urlOf(message.storage_path) || '';
  return '';
}
function appendReplyMediaPreview(target, message, compact) {
  var kind = message.message_type === 'gif' || message.mime_type === 'image/gif' ? 'GIF' : '사진';
  var src = replyMediaSource(message);
  var box = el('span', compact ? 'reply-compose-media' : 'reply-quote-media');
  if (src) {
    var image = el('img', compact ? 'reply-compose-thumb' : 'reply-quote-thumb');
    box.classList.add('reply-preview-loading');
    image.src = src; image.alt = kind; image.loading = 'lazy'; image.decoding = 'async';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('load', function () { box.classList.remove('reply-preview-loading'); }, { once: true });
    image.addEventListener('error', function () { box.classList.remove('reply-preview-loading'); }, { once: true });
    box.appendChild(image);
  } else {
    box.appendChild(el('span', 'reply-media-placeholder', kind));
  }
  box.appendChild(el('span', 'reply-media-label', kind + '에 답장'));
  if (src && !compact) {
    box.addEventListener('click', function (event) {
      event.stopPropagation();
      openLb(src);
    });
    box.title = kind + ' 원본 보기';
  }
  target.appendChild(box);
}
function setReplyInput(m) {
  if (!m || !m.seq) return hint('전송이 완료된 메시지에만 답글을 달 수 있습니다.');
  replyTarget = m;
  var c = convs.get(m.conversation_id), label = $('replyText');
  label.replaceChildren();
  var info = el('span', 'reply-compose-info');
  info.appendChild(el('strong', 'reply-compose-name', nameOf(c, m.sender_id)));
  if (m.message_type === 'image' || m.message_type === 'gif') {
    appendReplyMediaPreview(label, m, true);
  } else {
    var preview = m.message_type === 'audio' ? '음성 메시지' : String(m.content || '').replace(/\s+/g, ' ').trim().slice(0, 90);
    info.appendChild(el('span', 'reply-compose-caption', preview));
  }
  label.appendChild(info);
  $('replying').hidden = false;
  hideMentionMenu();
  inp.focus();
}
function clearReplyInput() {
  replyTarget = null;
  var box = $('replying'), label = $('replyText');
  if (box) box.hidden = true;
  if (label) label.replaceChildren();
}
function hideMentionMenu() {
  var menu = $('mentionMenu');
  if (menu) menu.hidden = true;
}
function mentionsIn(text) {
  var c = convs.get(active), ids = [], seen = new Set();
  if (!c) return ids;
  var re = /@([가-힣0-9]{1,12})/g, match;
  while ((match = re.exec(text))) {
    c.members.forEach(function (m) {
      if (!m.left && m.id !== me.id && m.name === match[1] && !seen.has(m.id)) {
        seen.add(m.id); ids.push(m.id);
      }
    });
  }
  return ids;
}
function updateMentionMenu() {
  var menu = $('mentionMenu'), c = convs.get(active);
  if (!menu || !c) { hideMentionMenu(); return; }
  var cursor = inp.selectionStart || 0, before = inp.value.slice(0, cursor);
  var match = /(^|\s)@([가-힣0-9]{0,12})$/.exec(before);
  if (!match) { hideMentionMenu(); return; }
  var query = match[2], candidates = activeMembers(c).filter(function (m) {
    return m.id !== me.id && m.name.indexOf(query) === 0;
  }).slice(0, 6);
  if (!candidates.length) { hideMentionMenu(); return; }
  menu.replaceChildren();
  candidates.forEach(function (member) {
    var option = el('button', 'mention-option', '@' + member.name);
    option.type = 'button';
    option.addEventListener('mousedown', function (e) { e.preventDefault(); });
    option.addEventListener('click', function () {
      var start = match.index + match[1].length;
      inp.value = inp.value.slice(0, start) + '@' + member.name + ' ' + inp.value.slice(cursor);
      var next = start + member.name.length + 2;
      inp.focus(); inp.setSelectionRange(next, next); fitInput(); hideMentionMenu();
    });
    menu.appendChild(option);
  });
  menu.hidden = false;
}
function fillQuote(quote, m, c) {
  var original = m._replyTarget || replyTargetsById.get(m.reply_to) || (shown.get(m.reply_to) && shown.get(m.reply_to).m);
  quote.replaceChildren(el('span', 'reply-quote-name', nameOf(c, m.reply_sender_id || (original && original.sender_id))));
  if (original && (original.message_type === 'image' || original.message_type === 'gif')) {
    appendReplyMediaPreview(quote, original, false);
  } else {
    var quoteText = m.reply_preview || (original ? String(original.content || '').replace(/\s+/g, ' ').trim() : '메시지');
    quote.appendChild(el('span', 'reply-quote-text', quoteText));
  }
}
function refreshQuotes(arr) {     // 답글 원본이 늦게 도착한 경우 인용 부분만 다시 그린다
  arr.forEach(function (m) {
    var en = m.reply_to && shown.get(m.id), target = en && replyTargetsById.get(m.reply_to);
    if (target && !m._replyTarget) fillQuote(en.el.querySelector('.reply-quote'), m, convs.get(m.conversation_id));
  });
}
function closePicker() {
  if (!openPicker) return;
  openPicker.box.remove(); openPicker = null;
}
function togglePicker(en, btn) {  // 이모지 버튼 7개는 눌렀을 때만 만든다
  var same = openPicker && openPicker.btn === btn;
  closePicker();
  if (same) return;
  var box = el('div', 'emoji-picker');
  REACTION_EMOJIS.forEach(function (emoji) {
    var eb = el('button', 'emoji-choice', emoji);
    eb.type = 'button'; eb.title = emoji;
    eb.addEventListener('click', function () { closePicker(); toggleReaction(en, emoji); });
    box.appendChild(eb);
  });
  btn.parentNode.insertBefore(box, btn.nextSibling);
  openPicker = { box: box, btn: btn };
}
function addEntry(m) {
  var c = convs.get(m.conversation_id);
  var mine = m.sender_id === me.id;
  var d = el('div', 'm' + (mine ? ' me' : ''));
  d.dataset.id = m.id;
  d.dataset.createdAt = m.created_at || '';
  var col = el('div', 'col'), sn = null, pg = null;
  if (!mine && c && ((c.type === 'open' || c.type === 'group') || adminIds.has(m.sender_id))) {
    sn = el('div', 'sn'); setAdminName(sn, m.sender_id, nameOf(c, m.sender_id)); col.appendChild(sn);
  }
  if (m.reply_to) {
    var quote = el('div', 'reply-quote');
    fillQuote(quote, m, c);
    col.appendChild(quote);
  }
  var b = el('div', 'b'), audioPlayer = null;
  if (m.message_type === 'image' || m.message_type === 'gif') {
    b.className = 'b img media-loading' + (m.message_type === 'gif' ? ' gif' : '');
    b.setAttribute('aria-busy', 'true');
    var im = new Image();
    im.alt = m.message_type === 'gif' ? 'GIF' : '사진';
    im.loading = 'lazy'; im.decoding = 'async'; im.draggable = false;
    im.addEventListener('load', function () { b.classList.remove('media-loading'); b.setAttribute('aria-busy', 'false'); if (stick) msEl.scrollTop = msEl.scrollHeight; });
    im.addEventListener('error', function () { b.classList.remove('media-loading'); b.setAttribute('aria-busy', 'false'); });
    im.addEventListener('click', function () { openLb(im.currentSrc || im.src); });
    if (m.message_type === 'gif') {
      if (isGiphyMediaUrl(m.content)) im.src = m.content;
      else { im.alt = 'GIF 주소가 올바르지 않습니다'; b.classList.remove('media-loading'); }
    } else {
      im.addEventListener('error', function () {
        if (im._retried || m._blob) return;
        im._retried = true; urls.delete(m.storage_path); setSrc(im, m);
      });
      setSrc(im, m);
    }
    b.appendChild(im);
    if (m._st === 'sending') { pg = el('div', 'pg'); b.appendChild(pg); }
  } else if (m.message_type === 'audio') {
    b.className = 'b audio';
    var player = el('audio', 'voice-player');
    audioPlayer = player;
    player.controls = true;
    player.preload = 'none';
    player.setAttribute('controlsList', 'nodownload');
    player.setAttribute('aria-label', '음성 메시지 재생');
    player.addEventListener('error', function () {
      if (player._retried || m._audioBlob) return;
      player._retried = true;
      audioUrls.delete(m.storage_path);
      signAudioMany([m]).then(function () {
        var fresh = audioUrls.get(m.storage_path);
        if (fresh && fresh.u) player.src = fresh.u;
      });
    });
    player.addEventListener('waiting', function () { b.classList.add('audio-buffering'); });
    player.addEventListener('canplay', function () { player._retried = false; b.classList.remove('audio-buffering'); });
    player.addEventListener('playing', function () { b.classList.remove('audio-buffering'); });
    if (m._audioBlob) player.src = m._audioBlob;
    else setAudioSrc(player, m);
    b.appendChild(player);
    if (m._st === 'sending') { pg = el('div', 'pg', '음성 업로드 중…'); b.appendChild(pg); }
  } else renderMessageText(b, m, c);
  col.appendChild(b);
  renderLinkPreview(col, m);

  var actions = el('div', 'message-actions');
  var replyBtn = el('button', 'reply-btn', '답글');
  var pinBtn = el('button', 'pin-btn', '고정');
  var reactBtn = el('button', 'react-btn', '☺');
  reactBtn.title = '반응 추가';
  reactBtn.setAttribute('aria-label', '반응 추가');
  replyBtn.type = 'button'; replyBtn.disabled = !m.seq;
  pinBtn.type = 'button'; pinBtn.disabled = !m.seq;
  pinBtn.addEventListener('click', function () { togglePinMessage(m); });
  reactBtn.type = 'button';
  replyBtn.addEventListener('click', function () { setReplyInput(m); });
  reactBtn.addEventListener('click', function () { togglePicker(en, reactBtn); });
  actions.appendChild(replyBtn); actions.appendChild(pinBtn); actions.appendChild(reactBtn);
  if (isAdmin() && m.seq) {
    var delBtn = el('button', 'admin-delete-btn', '삭제');
    delBtn.type = 'button';
    delBtn.title = '관리자 메시지 삭제';
    delBtn.addEventListener('click', function () { adminDeleteMessage(m); });
    actions.appendChild(delBtn);
  }
  col.appendChild(actions);
  var reactionRow = el('div', 'reaction-row');
  reactionRow.hidden = true;
  col.appendChild(reactionRow);

  var meta = el('div', 'meta'), u = el('span', 'u'), rt = el('button', 'rt', '재시도'), t = el('span', 't');
  rt.type = 'button'; rt.hidden = true;
  meta.appendChild(u); meta.appendChild(rt); meta.appendChild(t);
  d.appendChild(col); d.appendChild(meta);
  var en = { m: m, el: d, sn: sn, u: u, rt: rt, t: t, pg: pg, audioPlayer: audioPlayer, reactionRow: reactionRow, replyBtn: replyBtn, pinBtn: pinBtn };
  rt.addEventListener('click', function () { retry(en.m); });
  shown.set(m.id, en);
  renderReactionBar(en);
  updatePinButton(en);
  paint(en);
  return d;
}
function paint(en) {
  var m = en.m, st = m._st || 'sent';
  en.t.textContent = fmt(m.created_at);
  en.rt.hidden = st !== 'failed';
  if (en.replyBtn) en.replyBtn.disabled = !m.seq;
  if (m.seq != null) en.el.dataset.seq = m.seq;
  if (st === 'sending') { en.u.className = 'u s'; en.u.textContent = '전송 중…'; }
  else if (st === 'failed') { en.u.className = 'u f'; en.u.textContent = '전송 실패'; }
  else { en.u.className = 'u'; paintNum(en); }
  if (en.pg) {
    if (st === 'sending' && m.message_type === 'audio') en.pg.textContent = '음성 업로드 중…';
    else if (st === 'sending' && m._p != null && m._p < 100) en.pg.textContent = '업로드 ' + m._p + '%';
    else { en.pg.remove(); en.pg = null; }
  }
}
function paintNum(en) {           // 읽음 숫자: 안 읽은 사람이 없으면 비운다
  var n = unreadOf(en.m), s = n > 0 ? String(n) : '';
  if (en.u.textContent !== s) en.u.textContent = s;
}
function refreshNums() {
  shown.forEach(function (en) { if (!en.m._st || en.m._st === 'sent') paintNum(en); });
}
var numsT = null;
function scheduleNums() {         // 여러 명이 동시에 읽어도 한 번만 다시 계산한다
  if (!numsT) numsT = setTimeout(function () { numsT = null; refreshNums(); }, 150);
}
function refreshNames() {
  shown.forEach(function (en) {
    if (en.sn) setAdminName(en.sn, en.m.sender_id, nameOf(convs.get(en.m.conversation_id), en.m.sender_id));
  });
}
function isPinned(messageId) {
  return conversationPins.some(function (p) { return p.message_id === messageId; });
}
function updatePinButton(en) {
  if (!en || !en.pinBtn) return;
  var pinned = isPinned(en.m.id);
  en.pinBtn.textContent = pinned ? '고정 해제' : '고정';
  en.pinBtn.title = pinned ? '고정 해제' : '이 메시지 고정';
  if (en.el) en.el.classList.toggle('is-pinned', pinned);
}
function renderPins() {
  var box = $('pins');
  box.replaceChildren();
  if (!conversationPins.length) {
    box.hidden = true;
    shown.forEach(updatePinButton);
    return;
  }
  box.hidden = false;
  box.appendChild(el('span', 'pins-label', '고정'));
  conversationPins.forEach(function (pin) {
    var msg = pin.message || {};
    var preview = msg.message_type === 'image' ? '사진' : msg.message_type === 'gif' ? 'GIF' : msg.message_type === 'audio' ? '음성 메시지' : String(msg.content || '메시지').replace(/\s+/g, ' ').slice(0, 60);
    var item = el('div', 'pin-item');
    var jump = el('button', 'pin-jump', (nameOf(convs.get(active), msg.sender_id) || '메시지') + ' · ' + preview);
    jump.type = 'button';
    jump.addEventListener('click', function () { jumpToPinned(pin); });
    var remove = el('button', 'pin-remove', '×');
    remove.type = 'button'; remove.title = '고정 해제';
    remove.addEventListener('click', function () { togglePinMessage({ id: pin.message_id }); });
    item.appendChild(jump); item.appendChild(remove); box.appendChild(item);
  });
  shown.forEach(updatePinButton);
}
async function loadPins(id, tok) {
  if (!id) return;
  var r = await sb.from('conversation_pins')
    .select('id,conversation_id,message_id,pinned_by,created_at')
    .eq('conversation_id', id).order('created_at', { ascending: false }).limit(20);
  if (r.error || tok !== loadTok) {
    if (tok === loadTok) { $('pins').replaceChildren(); $('pins').hidden = true; }
    return;
  }
  var ids = r.data.map(function (p) { return p.message_id; });
  var messageMap = new Map();
  if (ids.length) {
    var m = await sb.from('messages')
      .select('id,seq,sender_id,content,message_type,created_at')
      .in('id', ids).eq('conversation_id', id);
    if (m.error || tok !== loadTok) {
      if (tok === loadTok) { $('pins').replaceChildren(); $('pins').hidden = true; }
      return;
    }
    (m.data || []).forEach(function (x) { messageMap.set(x.id, x); });
  }
  conversationPins = r.data.filter(function (p) { return messageMap.has(p.message_id); })
    .map(function (p) { p.message = messageMap.get(p.message_id); return p; });
  renderPins();
  if (stick && !firstLoading) toBottom();
}
async function togglePinMessage(message) {
  if (!active || !message || !message.id) return;
  var pinned = isPinned(message.id);
  var r = await sb.rpc(pinned ? 'unpin_message' : 'pin_message', { p_message: message.id });
  if (r.error) { hint('메시지를 고정하지 못했습니다.'); return; }
  await loadPins(active, loadTok);
  hint(pinned ? '메시지 고정을 해제했습니다.' : '메시지를 고정했습니다.');
}
async function jumpToPinned(pin) {
  if (!active || !pin) return;
  msEl.querySelectorAll('.pinned-focus').forEach(function (e) { e.classList.remove('pinned-focus'); });
  var here = shown.get(pin.message_id);
  if (here) {                     // 이미 화면에 있으면 서버에 묻지 않고 바로 이동한다
    stick = false;
    here.el.classList.add('pinned-focus');
    here.el.scrollIntoView({ block: 'center' });
    return;
  }
  var id = active, tok = loadTok;
  var target = await sb.from('messages').select(COLS)
    .eq('id', pin.message_id).eq('conversation_id', id).maybeSingle();
  if (target.error || !target.data || tok !== loadTok) { hint('고정된 메시지를 찾지 못했습니다.'); return; }
  var seq = Number(target.data.seq);
  var results = await Promise.all([
    sb.from('messages').select(COLS).eq('conversation_id', id).lte('seq', seq).order('seq', { ascending: false }).limit(15),
    sb.from('messages').select(COLS).eq('conversation_id', id).gt('seq', seq).order('seq', { ascending: true }).limit(15)
  ]);
  if (results[0].error || results[1].error || tok !== loadTok) { hint('고정된 메시지를 불러오지 못했습니다.'); return; }
  var before = results[0].data.reverse();
  var arr = before.concat(results[1].data);
  await hydrate(arr);
  if (tok !== loadTok) return;
  releaseSentBlobs();
  shown = new Map(); loadedEventIds = new Set(); openPicker = null;
  var frag = document.createDocumentFragment();
  arr.forEach(function (m) { frag.appendChild(addEntry(m)); });
  msEl.replaceChildren(frag);
  hasMore = before.length === 15; firstLoading = false;
  msEl.scrollTop = 0; stick = false;
  var entry = shown.get(pin.message_id);
  if (entry) {
    entry.el.classList.add('pinned-focus');
    entry.el.scrollIntoView({ block: 'center' });
  }
  renderEvents();
}
function insertTimelineEntry(node, timestamp) {
  var time = Date.parse(timestamp || ''), before = null;
  if (Number.isFinite(time)) {    // 최신 쪽이 대부분이므로 아래에서부터 자리를 찾는다
    for (var e = msEl.lastElementChild; e; e = e.previousElementSibling) {
      var t = Date.parse(e.dataset.createdAt || '');
      if (Number.isFinite(t) && t <= time) break;
      if (Number.isFinite(t)) before = e;
    }
  }
  msEl.insertBefore(node, before);
}
function renderConversationEvent(event, followLatest) {
  if (!event || loadedEventIds.has(event.id)) return;
  loadedEventIds.add(event.id);
  var c = convs.get(event.conversation_id);
  var actor = nameOf(c, event.actor_id), target = nameOf(c, event.target_id);
  var message = event.event_type === 'kicked'
    ? target + '님이 방에서 강퇴되었습니다.'
    : actor + '님이 ' + target + '님을 차단했습니다.';
  var line = el('div', 'system-event', message);
  line.dataset.eventId = event.id;
  line.dataset.createdAt = event.created_at || '';
  insertTimelineEntry(line, event.created_at);
  // 과거 이벤트를 불러올 때는 스크롤을 내리지 않는다. 실시간 최신 이벤트만 맨 아래로 따라간다.
  if (followLatest && line === msEl.lastElementChild && stick) {
    msEl.scrollTop = msEl.scrollHeight;
  }
}
async function loadConversationEvents(id, tok) {
  if (!id) return;
  var r = await sb.from('conversation_events')
    .select('id,conversation_id,actor_id,target_id,event_type,created_at')
    .eq('conversation_id', id).order('created_at', { ascending: false }).limit(50);
  if (r.error || tok !== loadTok || active !== id) return;
  conversationEvents = (r.data || []).reverse();
  renderEvents();
}
function renderEvents() {
  if (firstLoading || !conversationEvents.length) return;
  // 아직 불러오지 않은 과거 구간의 알림은 이전 메시지를 불러올 때 함께 표시한다.
  var first = firstSeqEntry(), oldest = hasMore && first ? ts(first.dataset.createdAt) : 0;
  conversationEvents.forEach(function (event) {
    if (ts(event.created_at) >= oldest) renderConversationEvent(event, false);
  });
  if (stick) toBottom();
}
function appendMsg(m) {
  if (m.conversation_id !== active) return;
  if (firstLoading) { queued.push(m); return; }
  if (shown.has(m.id)) return;
  var go = stick || m.sender_id === me.id;
  var empty = msEl.querySelector('.chat-empty');
  if (empty) empty.remove();
  msEl.appendChild(addEntry(m));
  while (msEl.childElementCount > DOM_CAP) {
    var f = msEl.firstElementChild;
    shown.delete(f.dataset.id); reactionsByMessage.delete(f.dataset.id); msEl.removeChild(f); hasMore = true;
  }
  if (go) { msEl.scrollTop = msEl.scrollHeight; stick = true; }
}

/* ---------- Signed URL / 사진 보기 ---------- */
function urlOf(p) { var e = urls.get(p); return e && e.exp > Date.now() + 60000 ? e.u : null; }
var signing = new Map();          // 요청 중인 경로 -> Promise (같은 파일의 주소를 두 번 요청하지 않는다)
var URL_STORE = 'sdjchat_image_urls';
function restoreUrls() {          // 새로고침해도 같은 주소를 써야 브라우저가 받아 둔 사진을 재사용한다
  try {
    JSON.parse(sessionStorage.getItem(URL_STORE) || '[]').forEach(function (x) {
      if (x[1].exp > Date.now() + 60000) urls.set(x[0], x[1]);
    });
  } catch (e) {}
}
function saveUrls() {
  try { sessionStorage.setItem(URL_STORE, JSON.stringify(Array.from(urls).slice(-100))); } catch (e) {}
}
function signPaths(bucket, cache, paths) {
  var need = [], wait = [];
  paths.forEach(function (p) {
    var cached = cache.get(p), key = bucket + '/' + p;
    if (cached && cached.exp > Date.now() + 60000) return;
    if (signing.has(key)) wait.push(signing.get(key));
    else if (need.indexOf(p) < 0) need.push(p);
  });
  if (need.length) {
    var done = function () { need.forEach(function (p) { signing.delete(bucket + '/' + p); }); };
    var request = sb.storage.from(bucket).createSignedUrls(need, 3600).then(function (r) {
      if (!r.error && r.data) r.data.forEach(function (x) {
        if (x.signedUrl && x.path) cache.set(x.path, { u: x.signedUrl, exp: Date.now() + 3600000 });
      });
      if (cache === urls) saveUrls();
      done();
    }, done);
    need.forEach(function (p) { signing.set(bucket + '/' + p, request); });
    wait.push(request);
  }
  return Promise.all(wait);
}
function signAudioMany(arr) {
  return signPaths(AUDIO_BUCKET, audioUrls, arr.filter(function (m) {
    return m.message_type === 'audio' && m.storage_path && !m._audioBlob;
  }).map(function (m) { return m.storage_path; }));
}
function signMany(arr) {
  return Promise.all([signPaths(BUCKET, urls, arr.filter(function (m) {
    return m.message_type === 'image' && m.storage_path && !m._blob;
  }).map(function (m) { return m.storage_path; })), signAudioMany(arr)]);
}
function setSrc(im, m) {
  if (m._blob) { im.src = m._blob; return; }
  var u = urlOf(m.storage_path);
  if (u) { im.src = u; return; }
  signMany([m]).then(function () {
    var u2 = urlOf(m.storage_path);
    if (u2) im.src = u2; else im.alt = '사진을 불러오지 못했습니다';
  });
}
function setAudioSrc(player, m) {
  if (m._audioBlob) { player.src = m._audioBlob; return; }
  var cached = audioUrls.get(m.storage_path);
  if (cached && cached.exp > Date.now() + 60000) { player.src = cached.u; return; }
  signAudioMany([m]).then(function () {
    var fresh = audioUrls.get(m.storage_path);
    if (fresh && fresh.u && !player.src) player.src = fresh.u;
    else if (fresh && fresh.u) player.src = fresh.u;
  });
}
function openLb(src) {
  if (!src) return;
  $('lb').firstElementChild.src = src;
  $('lb').hidden = false;
}
function closeLb() { $('lb').hidden = true; $('lb').firstElementChild.removeAttribute('src'); }

/* ---------- 메시지 전송 ---------- */
var lastOutgoingAt = 0;
var SEND_COOLDOWN_MS = 800;

function beginOutgoingMessage() {
  var now = Date.now();
  var remaining = SEND_COOLDOWN_MS - (now - lastOutgoingAt);
  if (remaining > 0) {
    hint('도배 방지를 위해 잠깐 기다린 뒤 다시 보내 주세요.');
    return false;
  }
  lastOutgoingAt = now;
  return true;
}

function fitInput() {
  inp.style.height = 'auto';
  inp.style.height = Math.min(inp.scrollHeight, 120) + 'px';
}
function newMsg(type) {
  var target = replyTarget, c = convs.get(active);
  var replyPreview = target ? (target.message_type === 'image' ? '사진' : target.message_type === 'gif' ? 'GIF' : target.message_type === 'audio' ? '음성 메시지' : String(target.content || '').replace(/\s+/g, ' ').trim().slice(0, 90)) : null;
  return { id: uuid(), seq: null, conversation_id: active, sender_id: me.id, content: '', message_type: type,
           storage_path: null, mime_type: null, file_size: null,
           reply_to: target ? target.id : null, reply_sender_id: target ? target.sender_id : null,
           reply_preview: replyPreview, mention_user_ids: [], created_at: new Date().toISOString(), _st: 'sending', _replyTarget: target || null };
}
function sendText() {
  if (!active) return;
  var text = inp.value.trim();
  if (!text || !beginOutgoingMessage()) return;
  var m = newMsg('text');
  m.content = text.slice(0, MAXLEN);
  m.mention_user_ids = mentionsIn(m.content);
  inp.value = ''; fitInput(); hint(''); hideMentionMenu(); clearReplyInput();
  appendMsg(m);
  post(m);
}
function retry(m) {
  var remaining = (m._rateLimitedUntil || 0) - Date.now();
  if (remaining > 0) {
    hint('도배 방지를 위해 잠깐 기다린 뒤 다시 보내 주세요.');
    return;
  }
  if (m.message_type === 'image' && !m._up) upload(m);
  else if (m.message_type === 'audio' && !m._up) uploadAudio(m);
  else post(m);
}
async function post(m) {         // 서버(DB) 저장이 끝난 뒤에만 '전송 완료'로 표시한다
  outbox.set(m.id, m);
  m._st = 'sending';
  var en = shown.get(m.id); if (en) paint(en);
  var row = { id: m.id, conversation_id: m.conversation_id, content: m.content, message_type: m.message_type,
    reply_to: m.reply_to || null, mention_user_ids: m.mention_user_ids || [] };
  if (m.message_type === 'image' || m.message_type === 'audio') { row.storage_path = m.storage_path; row.mime_type = m.mime_type; row.file_size = m.file_size; }
  var returned = 'seq,created_at,reply_sender_id,reply_preview,mention_user_ids';
  var r = await sb.from('messages').insert(row).select(returned).single();
  if (r.error && r.error.code === '23505') r = await sb.from('messages').select(returned).eq('id', m.id).single();   // 이미 저장된 메시지(재시도)
  if (r.error) {
    m._st = 'failed';
    en = shown.get(m.id); if (en) paint(en);
    if (r.error.code === 'P0001' && /message_rate_limited/.test(r.error.message || '')) {
      m._rateLimitedUntil = Date.now() + SEND_COOLDOWN_MS + 50;
      hint('도배 방지를 위해 잠깐 기다린 뒤 재시도해 주세요.');
    } else {
      hint('메시지 전송 실패 (' + (r.error.code || '오류') + '): ' + (r.error.message || '다시 시도해 주세요.'));
    }
    return;
  }
  m.seq = r.data.seq; m.created_at = r.data.created_at; m._st = 'sent'; m._file = null;
  m.reply_sender_id = r.data.reply_sender_id; m.reply_preview = r.data.reply_preview;
  m.mention_user_ids = r.data.mention_user_ids || m.mention_user_ids || [];
  outbox.delete(m.id);
  if (m._giphyItem) { giphyTrack(m._giphyItem, 'onsent'); m._giphyItem = null; }
  kickPush(m.id);
  en = shown.get(m.id); if (en) paint(en);
  var c = convs.get(m.conversation_id);
  if (c) { c.lastAt = m.created_at; bumpConv(c); }
  scheduleRead();
}
function retryFailed() {
  var now = Date.now();
  outbox.forEach(function (m) {
    if (m._st === 'failed' && (!m._rateLimitedUntil || m._rateLimitedUntil <= now)) retry(m);
  });
}

/* 사진 */
function imageMimeOf(f) {
  var type = String(f.type || '').toLowerCase();
  if (EXT[type]) return type;
  // 일부 Chromebook 파일 앱은 MIME을 비워서 전달하므로 파일 확장자로 보완한다.
  if (!type || type === 'application/octet-stream') {
    var name = String(f.name || '').toLowerCase();
    if (/\.jpe?g$/.test(name)) return 'image/jpeg';
    if (/\.png$/.test(name)) return 'image/png';
    if (/\.webp$/.test(name)) return 'image/webp';
    if (/\.gif$/.test(name)) return 'image/gif';
  }
  return null;
}
function sendImage(f) {
  if (!active) return;
  var mime = imageMimeOf(f);
  if (!mime) return hint('JPEG, PNG, WebP, GIF 파일만 보낼 수 있습니다.');
  if (f.size > MAX_IMG) return hint('사진과 GIF는 10MB 이하만 보낼 수 있습니다. (' + (f.size / 1048576).toFixed(1) + 'MB)');
  if (f.size < 1) return hint('빈 파일입니다.');
  if (!beginOutgoingMessage()) return;
  var m = newMsg('image');
  m.storage_path = active + '/' + uuid() + '.' + EXT[mime];
  m.mime_type = mime; m.file_size = f.size; m._file = f; m._blob = URL.createObjectURL(f); m._p = 0;
  clearReplyInput(); hideMentionMenu(); hint('');
  appendMsg(m);
  upload(m);
}
async function upload(m) {
  outbox.set(m.id, m);
  m._st = 'sending'; m._p = 0;
  var en = shown.get(m.id); if (en) paint(en);
  try { await putObject(m); m._up = true; }
  catch (e) {
    m._st = 'failed';
    en = shown.get(m.id); if (en) paint(en);
    hint('사진 업로드에 실패했습니다. 재시도를 눌러 주세요.');
    return;
  }
  post(m);
}
async function putObject(m) {     // XHR 로 올려서 진행률을 얻는다. 파일은 Storage 에만 저장된다.
  var s = (await sb.auth.getSession()).data.session;
  if (!s) throw new Error('no session');
  return new Promise(function (res, rej) {
    var x = new XMLHttpRequest();
    x.open('POST', CFG.supabaseUrl.replace(/\/+$/, '') + '/storage/v1/object/' + BUCKET + '/' + m.storage_path);
    x.setRequestHeader('Authorization', 'Bearer ' + s.access_token);
    x.setRequestHeader('apikey', CFG.supabaseAnonKey);
    x.setRequestHeader('Content-Type', m.mime_type);
    x.setRequestHeader('x-upsert', 'false');
    x.setRequestHeader('cache-control', 'max-age=3600');   // 다시 열 때 사진을 또 내려받지 않도록
    x.timeout = 180000;
    x.upload.onprogress = function (e) {
      if (!e.lengthComputable) return;
      m._p = Math.min(99, Math.round(e.loaded * 100 / e.total));
      var en = shown.get(m.id);
      if (en && en.pg) en.pg.textContent = '업로드 ' + m._p + '%';
    };
    x.onload = function () {
      var dup = x.status === 409 || (x.status === 400 && /already exists|duplicate/i.test(x.responseText));
      if ((x.status >= 200 && x.status < 300) || dup) res(); else rej(new Error(x.responseText || ('HTTP ' + x.status)));
    };
    x.onerror = function () { rej(new Error('network')); };
    x.ontimeout = function () { rej(new Error('timeout')); };
    x.send(m._file);
  });
}

/* ---------- 음성 메시지 ---------- */
function audioTypeOf(recorderType) {
  var mime = String(recorderType || '').toLowerCase().split(';')[0].trim();
  return AUDIO_EXT[mime] ? mime : null;
}
function sendAudioBlob(blob, mime, conversationId) {
  var targetConversation = conversationId || active;
  if (!targetConversation || !convs.has(targetConversation)) return hint('녹음한 대화방에 더 이상 접근할 수 없습니다.');
  mime = audioTypeOf(mime || blob.type);
  if (!mime) return hint('이 브라우저의 녹음 형식을 지원하지 않습니다.');
  if (!blob || blob.size < 1) return hint('녹음된 음성이 없습니다.');
  if (blob.size > MAX_AUDIO) return hint('음성 메시지는 10MB 이하만 보낼 수 있습니다.');
  if (!beginOutgoingMessage()) return;
  var m = newMsg('audio');
  m.conversation_id = targetConversation;
  m.storage_path = targetConversation + '/' + uuid() + '.' + AUDIO_EXT[mime];
  m.mime_type = mime;
  m.file_size = blob.size;
  m._file = blob;
  m._audioBlob = URL.createObjectURL(blob);
  clearReplyInput(); hideMentionMenu(); hint('');
  appendMsg(m);
  uploadAudio(m);
}
async function uploadAudio(m) {
  outbox.set(m.id, m);
  m._st = 'sending';
  var en = shown.get(m.id); if (en) paint(en);
  try {
    var result = await sb.storage.from(AUDIO_BUCKET).upload(m.storage_path, m._file, {
      contentType: m.mime_type,
      cacheControl: '3600',
      upsert: false
    });
    if (result.error) throw result.error;
    m._up = true;
    if (m._audioBlob) { URL.revokeObjectURL(m._audioBlob); m._audioBlob = null; }
    await signAudioMany([m]);
    en = shown.get(m.id);
    if (en && en.audioPlayer) setAudioSrc(en.audioPlayer, m);
  } catch (e) {
    m._st = 'failed';
    en = shown.get(m.id); if (en) paint(en);
    hint('음성 업로드에 실패했습니다. 재시도 버튼을 눌러 주세요.');
    return;
  }
  post(m);
}
function recordTimeText(ms) {
  var total = Math.floor(ms / 1000);
  return ('0' + Math.floor(total / 60)).slice(-2) + ':' + ('0' + (total % 60)).slice(-2);
}
function stopVoiceRecording(cancel) {
  if (!voiceRecorder) return;
  if (cancel) voiceCancelled = true;
  if (voiceRecorder.state !== 'inactive') voiceRecorder.stop();
}
function finishVoiceRecording() {
  if (!voiceRecorder) return;
  $('voiceSend').disabled = true;
  setButtonBusy($('voiceSend'), true);
  $('voiceSend').textContent = '전송 중';
  stopVoiceRecording(false);
}
function updateVoiceRecordingStatus() {
  if (!voiceRecorder || voiceRecorder.state !== 'recording') return;
  var elapsed = Math.min(Date.now() - voiceStartedAt, MAX_RECORD_MS);
  $('recordingText').textContent = recordTimeText(elapsed);
  $('recordingProgress').style.width = Math.min(100, elapsed / MAX_RECORD_MS * 100) + '%';
  if (elapsed >= MAX_RECORD_MS) finishVoiceRecording();
}
async function toggleVoiceRecording() {
  if (voiceRecorder && voiceRecorder.state === 'recording') {
    finishVoiceRecording();
    return;
  }
  if (voiceStarting || voiceRecorder) return;
  if (!active) return hint('대화방을 먼저 선택하세요.');
  if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia || !window.MediaRecorder) {
    return hint('이 브라우저에서는 음성 녹음을 지원하지 않습니다.');
  }
  voiceStarting = true;
  try {
    var stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    voiceStream = stream;
    var choices = ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4'];
    var selected = '';
    for (var i = 0; i < choices.length; i++) {
      if (MediaRecorder.isTypeSupported && MediaRecorder.isTypeSupported(choices[i])) { selected = choices[i]; break; }
    }
    var recorder = new MediaRecorder(stream, selected ? { mimeType: selected } : undefined);
    voiceRecorder = recorder;
    voiceConversationId = active;
    voiceParts = [];
    voiceCancelled = false;
    voiceStartedAt = Date.now();
    voiceMime = recorder.mimeType || selected || 'audio/webm';
    $('recordingBar').hidden = false;
    $('recordingText').textContent = '00:00';
    $('recordingProgress').style.width = '0%';
    $('voiceb').disabled = true;
    $('voiceb').classList.add('recording');
    $('voiceSend').disabled = false;
    $('voiceSend').textContent = '보내기';
    recorder.addEventListener('dataavailable', function (event) {
      if (event.data && event.data.size) voiceParts.push(event.data);
    });
    recorder.addEventListener('error', function () {
      voiceCancelled = true;
      hint('음성 녹음 중 오류가 발생했습니다.');
      if (recorder.state !== 'inactive') recorder.stop();
    });
    recorder.addEventListener('stop', function () {
      var cancelled = voiceCancelled;
      var finalType = audioTypeOf(recorder.mimeType || voiceMime) || 'audio/webm';
      var blob = new Blob(voiceParts, { type: finalType });
      var recordedConversation = voiceConversationId;
      voiceParts = [];
      if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
      if (voiceLimitTimer) { clearTimeout(voiceLimitTimer); voiceLimitTimer = null; }
      if (voiceStream) voiceStream.getTracks().forEach(function (track) { track.stop(); });
      voiceStream = null;
      voiceRecorder = null;
      voiceMime = '';
      voiceStartedAt = 0;
      voiceConversationId = null;
      $('recordingBar').hidden = true;
      $('voiceb').disabled = false;
      $('voiceb').classList.remove('recording');
      $('voiceSend').disabled = false;
      setButtonBusy($('voiceSend'), false);
      $('voiceSend').textContent = '보내기';
      $('recordingProgress').style.width = '0%';
      if (cancelled) return;
      sendAudioBlob(blob, finalType, recordedConversation);
    });
    recorder.start(250);
    voiceTimer = setInterval(updateVoiceRecordingStatus, 250);
    voiceLimitTimer = setTimeout(function () {
      if (voiceRecorder === recorder && recorder.state === 'recording') finishVoiceRecording();
    }, MAX_RECORD_MS);
    updateVoiceRecordingStatus();
  } catch (e) {
    if (voiceTimer) { clearInterval(voiceTimer); voiceTimer = null; }
    if (voiceLimitTimer) { clearTimeout(voiceLimitTimer); voiceLimitTimer = null; }
    if (voiceStream) voiceStream.getTracks().forEach(function (track) { track.stop(); });
    voiceStream = null; voiceRecorder = null; voiceParts = []; voiceMime = '';
    voiceConversationId = null; voiceStartedAt = 0;
    $('recordingBar').hidden = true;
    $('voiceb').disabled = false;
    $('voiceb').classList.remove('recording');
    $('voiceSend').disabled = false;
    $('voiceSend').textContent = '보내기';
    $('recordingProgress').style.width = '0%';
    hint(e && e.name === 'NotAllowedError' ? '마이크 권한을 허용해야 녹음할 수 있습니다.' : '마이크에 접근하지 못했습니다.');
  } finally {
    voiceStarting = false;
  }
}

/* ---------- GIPHY 검색 및 GIF 메시지 ---------- */
var gifPickerState = { query: '', offset: 0, total: 0, loading: false, token: 0, controller: null };

function isGiphyMediaUrl(value) {
  try {
    var u = new URL(value), host = u.hostname.toLowerCase(), path = u.pathname.toLowerCase();
    return u.protocol === 'https:' && !u.username && !u.password && !u.port &&
      (host === 'giphy.com' || host.endsWith('.giphy.com')) &&
      path.indexOf('/media/') === 0 && path.endsWith('.gif');
  } catch (e) { return false; }
}
function giphyTrack(item, action) {
  var raw = item && item.analytics && item.analytics[action] && item.analytics[action].url;
  if (!raw) return;
  try {
    var ping = new URL(raw);
    ping.searchParams.append('ts', Date.now().toString());
    ping.searchParams.append('customer_id', me && me.id ? me.id : 'sdjchat');
    fetch(ping.toString(), {
      method: 'GET', mode: 'no-cors', credentials: 'omit',
      cache: 'no-store', keepalive: true
    }).catch(function () {});
  } catch (e) {}
}
function openGifPicker() {
  if (!active) return hint('대화방을 먼저 선택하세요.');
  $('gifPicker').hidden = false;
  $('gifQuery').value = '';
  $('gifStatus').textContent = '';
  $('gifGrid').replaceChildren();
  gifPickerState.query = '';
  gifPickerState.offset = 0;
  gifPickerState.total = 0;
  fetchGifs(true);
  $('gifQuery').focus();
}
function closeGifPicker() {
  $('gifPicker').hidden = true;
  if (gifPickerState.controller) gifPickerState.controller.abort();
  gifPickerState.loading = false;
}
async function showGifSkeleton() {
  var grid = $('gifGrid');
  for (var i = 0; i < 6; i++) {
    var tile = el('div', 'gif-skeleton skeleton-block');
    tile.setAttribute('aria-hidden', 'true'); grid.appendChild(tile);
  }
}
function clearGifSkeleton() { $('gifGrid').querySelectorAll('.gif-skeleton').forEach(removeSkeleton); }
async function fetchGifs(reset) {
  if (!CFG.giphyApiKey) {
    $('gifStatus').textContent = 'GIPHY API 키가 설정되지 않았습니다.';
    return;
  }
  if (gifPickerState.loading && !reset) return;
  if (reset && gifPickerState.controller) gifPickerState.controller.abort();
  var controller = new AbortController();
  gifPickerState.controller = controller;
  var token = ++gifPickerState.token;
  if (reset) {
    gifPickerState.offset = 0;
    gifPickerState.total = 0;
    $('gifGrid').replaceChildren();
  } else clearGifSkeleton();
  showGifSkeleton();
  $('gifGrid').setAttribute('aria-busy', 'true');
  gifPickerState.loading = true;
  $('gifMore').disabled = true;
  $('gifStatus').textContent = '';
  try {
    var params = new URLSearchParams({
      api_key: CFG.giphyApiKey,
      limit: '18',
      offset: String(gifPickerState.offset),
      rating: 'g',
      lang: 'ko',
      customer_id: me && me.id ? me.id : 'sdjchat'
    });
    var endpoint = gifPickerState.query
      ? 'https://api.giphy.com/v1/gifs/search'
      : 'https://api.giphy.com/v1/gifs/trending';
    if (gifPickerState.query) params.set('q', gifPickerState.query);
    var response = await fetch(endpoint + '?' + params.toString(), {
      method: 'GET',
      mode: 'cors',
      credentials: 'omit',
      cache: 'no-store',
      signal: controller.signal
    });
    if (!response.ok) throw new Error('HTTP ' + response.status);
    var payload = await response.json();
    if (token !== gifPickerState.token || $('gifPicker').hidden) return;
    var items = Array.isArray(payload.data) ? payload.data : [];
    gifPickerState.total = Number(payload.pagination && payload.pagination.total_count) || 0;
    if (!items.length && !gifPickerState.offset) {
      clearGifSkeleton(); $('gifGrid').setAttribute('aria-busy', 'false');
      $('gifStatus').textContent = '검색 결과가 없습니다.';
      $('gifMore').hidden = true;
      return;
    }
    var frag = document.createDocumentFragment();
    items.forEach(function (item) {
      var images = item && item.images;
      var preview = images && ((images.fixed_height_small && images.fixed_height_small.url) ||
        (images.fixed_height && images.fixed_height.url));
      var mediaCandidates = images ? [
        images.downsized && images.downsized.url,
        images.downsized_medium && images.downsized_medium.url,
        images.original && images.original.url
      ] : [];
      var media = null;
      for (var mi = 0; mi < mediaCandidates.length; mi++) {
        if (isGiphyMediaUrl(mediaCandidates[mi])) { media = mediaCandidates[mi]; break; }
      }
      if (!preview) return;
      var canSend = !!media;
      var pick = el('button', 'gif-result');
      pick.type = 'button';
      pick.disabled = !canSend;
      pick.title = item.title || 'GIF 선택';
      var image = new Image();
      image.src = preview;
      image.alt = item.title || 'GIF';
      image.loading = 'lazy';
      image.decoding = 'async';
      image.draggable = false;
      pick.classList.add('image-loading');
      image.addEventListener('load', function () { pick.classList.remove('image-loading'); giphyTrack(item, 'onload'); }, { once: true });
      image.addEventListener('error', function () { pick.classList.remove('image-loading'); pick.classList.add('load-failed'); }, { once: true });
      pick.appendChild(image);
      if (canSend) {
        pick.addEventListener('click', function () {
          giphyTrack(item, 'onclick');
          sendGiphyGif(item, media);
        });
      }
      frag.appendChild(pick);
    });
    clearGifSkeleton();
    $('gifGrid').appendChild(frag);
    $('gifGrid').setAttribute('aria-busy', 'false');
    gifPickerState.offset += items.length;
    var more = gifPickerState.offset < gifPickerState.total && items.length > 0;
    $('gifMore').hidden = !more;
    $('gifStatus').textContent = $('gifGrid').childElementCount ? '' : '표시할 수 있는 GIF가 없습니다.';
  } catch (error) {
    if (error && error.name === 'AbortError') return;
    if (token === gifPickerState.token) {
      clearGifSkeleton(); $('gifGrid').setAttribute('aria-busy', 'false');
      $('gifStatus').textContent = 'GIF를 불러오지 못했습니다. 잠시 후 다시 시도하세요.';
      $('gifMore').hidden = true;
    }
  } finally {
    if (token === gifPickerState.token) {
      gifPickerState.loading = false;
      clearGifSkeleton(); $('gifGrid').setAttribute('aria-busy', 'false');
      $('gifMore').disabled = false;
    }
  }
}
function searchGifs() {
  gifPickerState.query = $('gifQuery').value.trim().slice(0, 50);
  fetchGifs(true);
}
function sendGiphyGif(item, mediaUrl) {
  if (!active) return;
  if (!isGiphyMediaUrl(mediaUrl)) return hint('올바른 GIPHY GIF 주소가 아닙니다.');
  if (!beginOutgoingMessage()) return;
  var m = newMsg('gif');
  m.content = mediaUrl;
  m._giphyItem = item;
  clearReplyInput();
  hideMentionMenu();
  closeGifPicker();
  hint('');
  appendMsg(m);
  post(m);
}

/* ---------- 읽음 처리 ---------- */

function lastSeqEntry() {
  for (var e = msEl.lastElementChild; e; e = e.previousElementSibling) if (e.dataset.seq) return e;
  return null;
}
function scheduleRead() {         // 여러 번 호출돼도 0.5초 안에 한 번만 서버로 보낸다
  if (!pendingRead) pendingRead = setTimeout(function () { pendingRead = null; doRead(); }, 500);
}
function clearChatNotifications(id) {
  if (!id || !pushOk()) return;
  try {
    navigator.serviceWorker.getRegistration('/').then(function (reg) {
      if (!reg || !reg.getNotifications) return;
      return reg.getNotifications().then(function (list) {
        list.forEach(function (n) {
          if (n.data && n.data.c === id) n.close();
        });
      });
    }).catch(noop);
  } catch (e) {}
}
function doRead() {
  if (!active || firstLoading || !viewing(active)) return;   // 채팅방을 실제로 보고 있을 때만
  var conversationId = active;
  var c = convs.get(conversationId), mm = c && c.members.get(me.id), e = lastSeqEntry();
  if (!mm || !e) return;
  var seq = Number(e.dataset.seq);
  if (seq <= mm.seq) {
    if (c.unread) { c.unread = 0; setBadge(c); }
    clearChatNotifications(conversationId);
    return;
  }
  var prev = mm.seq;
  mm.seq = seq; c.unread = 0; setBadge(c);
  sb.rpc('mark_read', { p_conv: conversationId, p_message: e.dataset.id }).then(function (r) {
    if (r.error) { mm.seq = prev; setTimeout(scheduleRead, 3000); }
    else clearChatNotifications(conversationId);
  });
}

/* ---------- Realtime (연결 1개로 모든 변경 수신) ---------- */
var openReloadT = null, openReloadDue = 0, listDirty = false;
var OPEN_ROOMS_LAZY_MS = 20000;
function scheduleOpenRoomsReload(delay) {
  var wait = delay == null ? 500 : delay, due = Date.now() + wait;
  if (openReloadT && openReloadDue <= due) return;             // 더 빠른 예약이 이미 있다
  clearTimeout(openReloadT);
  openReloadDue = due;
  openReloadT = setTimeout(async function () {
    openReloadT = null;
    if (!sb || !me) return;
    if (document.hidden) { listDirty = true; return; }          // 안 보이는 탭은 다시 볼 때 갱신한다
    var r = await sb.rpc('list_open_rooms');
    if (!r.error && me) { openRooms = r.data || []; renderOpenRooms(); }
  }, wait);
}
// 메시지 수·인원수만 바뀐 경우: 서버에는 최대 20초에 한 번만 묻는다. 여러 기기가 동시에 몰리지 않게 조금씩 어긋나게 한다.
function refreshOpenRoomsLazily() { scheduleOpenRoomsReload(OPEN_ROOMS_LAZY_MS + Math.random() * 5000); }
function onConversationUpdate(row) {
  // 오픈채팅은 메시지가 올 때마다 DB 트리거가 이 행을 갱신하므로, 이름·방장·코드가 바뀐 때만 전체를 다시 불러온다.
  if (!row || !row.id) return;
  var c = convs.get(row.id), room = openRooms.find(function (x) { return x.id === row.id; });
  var changed = c
    ? c.name !== row.name || c.owner !== row.owner_id || c.room_code !== row.room_code
    : !room || room.name !== row.name;
  if (changed) scheduleReload();
  else if (row.type === 'open') refreshOpenRoomsLazily();
}
function startRealtime() {
  if (chan) return;
  var seen = false;
  chan = sb.channel('app-' + me.id)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, function (p) { onMsg(p.new); })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, onReactionChange)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversation_events' }, function (p) {
      if (p.new && p.new.conversation_id === active) renderConversationEvent(p.new, true);
    })
    .on('postgres_changes', { event: '*', schema: 'public', table: 'conversation_pins' }, function (p) {
      // 삭제 이벤트는 new 가 빈 객체이고 old 에 기본 키만 올 수 있다.
      var hit = p.eventType === 'DELETE'
        ? conversationPins.some(function (x) { return x.id === p.old.id; })
        : p.new && p.new.conversation_id === active;
      if (active && hit) loadPins(active, loadTok);
    })
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversation_members' }, function (p) { onMember(p.new); })
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversation_members' }, scheduleReload)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'friendships' }, scheduleReload)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'friendships' }, scheduleReload)
    .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'conversations' }, scheduleReload)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'conversations' }, function (p) { onConversationUpdate(p.new); })
    .on('postgres_changes', { event: 'DELETE', schema: 'public', table: 'conversations' }, scheduleReload)
    .on('postgres_changes', { event: 'UPDATE', schema: 'public', table: 'profiles' }, scheduleReload)
    .subscribe(function (status) {
      if (status === 'SUBSCRIBED') { setNet(true); if (seen) sync(); seen = true; }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setNet(false, '서버 연결 끊김 · 재연결 중');
    });
}
function refreshOnlineUsers() {
  if (!presenceChan) return;
  var state = presenceChan.presenceState(), next = new Set();
  Object.keys(state).forEach(function (key) {
    (state[key] || []).forEach(function (p) {
      if (p && p.user_id) next.add(p.user_id);
    });
  });
  var before = onlineUsers, changed = false;
  onlineUsers = next;
  convs.forEach(function (c) {    // 내 친구의 접속 상태가 바뀐 때만 목록을 다시 그린다
    if (changed || c.type !== 'direct') return;
    var o = otherOf(c);
    if (o && before.has(o.id) !== next.has(o.id)) changed = true;
  });
  if (changed) scheduleRender();
}
function startPresence() {
  if (presenceChan || !sb || !me) return;
  var pc = sb.channel('seogochat-presence', { config: { presence: { key: uuid() } } });
  presenceChan = pc;
  pc.on('presence', { event: 'sync' }, refreshOnlineUsers)
    .on('presence', { event: 'join' }, refreshOnlineUsers)
    .on('presence', { event: 'leave' }, refreshOnlineUsers)
    .subscribe(async function (status) {
      if (status === 'SUBSCRIBED') {
        try { await pc.track({ user_id: me.id }); refreshOnlineUsers(); }
        catch (e) { onlineUsers.delete(me.id); scheduleRender(); }
      } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') {
        onlineUsers.delete(me.id); scheduleRender();
      }
    });
}
function onMsg(m) {
  if (!m || !m.id) return;
  var c = convs.get(m.conversation_id);
  if (!c) { scheduleReload(); return; }
  var mine = m.sender_id === me.id;
  if (!mine || !c.lastAt || ts(m.created_at) > ts(c.lastAt)) { c.lastAt = m.created_at; bumpConv(c); }
  if (c.type === 'open') refreshOpenRoomsLazily();
  if (active === m.conversation_id) {
    var en = shown.get(m.id);
    if (en) {                                          // 내가 보낸 메시지가 돌아온 경우
      if (en.m._st !== 'sent') {
        en.m.seq = m.seq; en.m.created_at = m.created_at; en.m._st = 'sent';
        en.m.reply_sender_id = m.reply_sender_id; en.m.reply_preview = m.reply_preview;
        en.m.mention_user_ids = m.mention_user_ids || en.m.mention_user_ids || [];
        outbox.delete(m.id); paint(en);
      }
    } else {
      if (!c.members.has(m.sender_id)) scheduleReload();   // 처음 보는 발신자
      appendMsg(m);                                        // 도착한 순서대로 바로 표시한다
      if (m.reply_to) loadReplyTargets([m]).then(function () { refreshQuotes([m]); if (stick) toBottom(); });
    }
  }
  if (mine) return;
  if (viewing(m.conversation_id)) scheduleRead();          // 지금 보고 있는 방: 알림 없이 읽음 처리
  else { c.unread++; setBadge(c); notifyIncoming(c, m); }
}
function onReactionChange(payload) {
  if (!payload) return;
  var removed = payload.eventType === 'DELETE', row = removed ? payload.old : payload.new;   // 삭제 때 new 는 빈 객체다
  if (!row || !shown.has(row.message_id)) return;
  applyReaction(row, !removed);
}
function onMember(r) {
  if (!r) return;
  var c = convs.get(r.conversation_id), mm = c && c.members.get(r.user_id);
  if (!c || !mm) { scheduleReload(); return; }
  var left = !!r.left_at, seq = Number(r.last_read_seq) || 0;
  if (r.user_id === me.id && left && !mm.left) {
    toast('방에서 강퇴됨', '방장이 회원님을 이 대화방에서 내보냈습니다.', null);
  }
  if (left !== mm.left) scheduleReload();                // 나가기/다시 참가
  var other = r.user_id === me.id && seq > mm.seq;       // 다른 기기에서 내가 읽음 처리한 경우
  mm.left = left; mm.seq = Math.max(mm.seq, seq);
  if (other) scheduleReload();
  if (active === r.conversation_id) scheduleNums();      // 상대가 읽으면 숫자가 실시간으로 줄어든다
}
async function fillGap() {        // 연결이 끊겼던 동안 놓친 메시지 보충
  if (!active || firstLoading) return;
  var id = active, tok = loadTok;
  var e = lastSeqEntry();
  if (!e) { firstLoading = true; loadLatest(id, ++loadTok); return; }
  for (var i = 0; i < 5; i++) {
    e = lastSeqEntry();
    var r = await sb.from('messages').select(COLS).eq('conversation_id', id).gt('seq', Number(e.dataset.seq)).order('seq', { ascending: true }).limit(100);
    if (tok !== loadTok || r.error) return;
    await hydrate(r.data);
    if (tok !== loadTok) return;
    r.data.forEach(appendMsg);
    if (r.data.length < 100) break;
  }
  scheduleRead();
}
function sync() {
  if (!sb || !me) return;
  scheduleReload(); fillGap(); retryFailed();
}
function onVisible() {            // 탭을 오갈 때마다 전체를 다시 불러오지 않는다
  scheduleRead(); fillGap(); retryFailed();
  if (listDirty || !netOk || Date.now() - lastLoadAt > 60000) scheduleReload();
}

/* ---------- 친구 ---------- */
function say(t) { $('ast').textContent = t || ''; }
function errText(e) {
  var s = msgOf(e);
  if (s.indexOf('user_not_found') >= 0) return '존재하지 않는 코드입니다.';
  if (s.indexOf('lookup_rate_limited') >= 0) return '코드 검색을 너무 많이 시도했습니다. 10분 후 다시 시도하세요.';
  if (s.indexOf('self') >= 0) return '자신의 코드는 추가할 수 없습니다.';
  if (s.indexOf('invalid_code') >= 0) return '올바른 코드를 입력하세요.';
  if (s.indexOf('name_required') >= 0) return '이름을 입력하세요.';
  if (s.indexOf('invalid_name') >= 0) return '이름은 한글과 숫자만 사용해 12자 이내로 입력하세요.';
  if (s.indexOf('room_kicked_for_3_days') >= 0) return '이 방에서 강퇴되어 입장할 수 없습니다. 강퇴된 시점부터 3일 후 다시 입장할 수 있습니다.';
  if (s.indexOf('room_not_found') >= 0) return '존재하지 않는 방 코드입니다.';
  if (s.indexOf('room_owner_only') >= 0) return '방장만 할 수 있는 작업입니다.';
  return '처리하지 못했습니다. 네트워크를 확인하고 다시 시도하세요.';
}
async function doAdd() {
  var code = $('ac').value.trim();
  if (!/^\d{4}$/.test(code)) return say('4자리 숫자를 입력하세요.');
  if (code === me.code) return say('자신의 코드는 추가할 수 없습니다.');
  say('요청 중…'); $('ago').disabled = true; setButtonBusy($('ago'), true);
  var r = await sb.rpc('send_friend_request', { p_code: code });
  $('ago').disabled = false; setButtonBusy($('ago'), false);
  if (r.error) return say(errText(r.error));
  $('ac').value = '';
  if (r.data === 'sent') say('요청을 보냈습니다. 상대가 수락하면 목록에 추가됩니다.');
  else if (r.data === 'already_sent') say('이미 요청을 보냈습니다. 상대의 수락을 기다리는 중입니다.');
  else if (r.data === 'already_friends') say('이미 등록된 친구입니다.');
  else { say('친구가 추가되었습니다.'); reload(); }
}
async function answerReq(r, ok) {
  var res = await sb.rpc('respond_friend_request', { p_id: r.id, p_accept: ok });
  if (res.error) { say(errText(res.error)); }
  reqs = reqs.filter(function (x) { return x.id !== r.id; });
  renderReqs();
  reload();
}
async function removeFriend(c) {
  var o = otherOf(c);
  if (!o) return;
  if (!confirm(o.name + '님을 삭제할까요?\n서로의 목록에서 삭제되고 대화를 볼 수 없게 됩니다. 다시 친구가 되면 이전 대화가 복원됩니다.')) return;
  var r = await sb.rpc('remove_friend', { p_user: o.id });
  if (r.error) { alert('삭제하지 못했습니다. 네트워크를 확인하세요.'); return; }
  if (active === c.id) showList();
  reload();
}

/* ---------- 방 관리 ---------- */
function rsay(t) { $('rst').textContent = t || ''; }
function jsay(t) { $('jst').textContent = t || ''; }
async function doCreateOpenRoom() {
  var name = $('rn').value.trim();
  if (!name) return rsay('오픈채팅방 이름을 입력하세요.');
  $('rmkb').disabled = true; setButtonBusy($('rmkb'), true); rsay('오픈채팅방 만드는 중…');
  var r = await sb.rpc('create_open_room', { p_name: name });
  $('rmkb').disabled = false; setButtonBusy($('rmkb'), false);
  if (r.error) {
    var message = msgOf(r.error).indexOf('open_room_limit') >= 0
      ? '오픈채팅방은 한 사람당 하나만 만들 수 있습니다.'
      : errText(r.error);
    return rsay(message);
  }
  var room = Array.isArray(r.data) ? r.data[0] : r.data;
  $('rn').value = '';
  $('roomp').hidden = true;
  await reload();
  openChat(room.id);
  hint('오픈채팅방을 만들었습니다.');
}
async function doCreateCodeRoom() {
  var name = $('grn').value.trim();
  if (!name) return rsay('코드방 이름을 입력하세요.');
  $('grmb').disabled = true; setButtonBusy($('grmb'), true); rsay('6자리 코드방 만드는 중…');
  var r = await sb.rpc('create_code_room', { p_name: name });
  $('grmb').disabled = false; setButtonBusy($('grmb'), false);
  if (r.error) return rsay(errText(r.error));
  var room = Array.isArray(r.data) ? r.data[0] : r.data;
  $('grn').value = '';
  $('roomp').hidden = true;
  await reload();
  openChat(room.id);
  hint('방 코드 ' + room.room_code + '가 발급됐습니다. 참여자에게 공유하세요.');
}
async function joinCodeRoom() {
  var code = $('rc').value.trim();
  if (!/^\d{6}$/.test(code)) return jsay('방 코드 6자리를 입력하세요.');
  $('rcb').disabled = true; setButtonBusy($('rcb'), true); jsay('코드 확인 중…');
  var r = await sb.rpc('join_code_room', { p_code: code });
  $('rcb').disabled = false; setButtonBusy($('rcb'), false);
  if (r.error) {
    var m = msgOf(r.error);
    if (m.indexOf('room_kicked_for_3_days') >= 0) return jsay(errText(r.error));
    if (m.indexOf('room_lookup_rate_limited') >= 0) return jsay('코드 입력을 너무 많이 시도했습니다. 10분 후 다시 시도하세요.');
    if (m.indexOf('room_not_found') >= 0) return jsay('존재하지 않는 방 코드입니다.');
    if (m.indexOf('invalid_room_code') >= 0) return jsay('방 코드는 숫자 6자리입니다.');
    return jsay(errText(r.error));
  }
  if (!r.data || !r.data.ok) return jsay('방에 참가하지 못했습니다.');
  $('rc').value = ''; $('joinp').hidden = true;
  await reload();
  openChat(r.data.id);
}
async function joinOpenRoom(id, item) {
  if (item) { item.classList.add('is-skeleton-loading'); item.setAttribute('aria-busy', 'true'); }
  try {
    var r = await sb.rpc('join_open_room', { p_conv: id });
    if (r.error) { hint(errText(r.error)); return; }
    if (!r.data || !r.data.ok) { hint('이 오픈채팅방은 더 이상 참가할 수 없습니다.'); scheduleOpenRoomsReload(); return; }
    await reload();
    openChat(id);
  } finally {
    if (item) { item.classList.remove('is-skeleton-loading'); item.setAttribute('aria-busy', 'false'); }
  }
}
function nameNotice(message) { toast('이름 수정', message, null); }
async function editMyName() {
  var availableAt = me.nameChangedAt ? new Date(me.nameChangedAt).getTime() + 7 * 24 * 60 * 60 * 1000 : 0;
  if (availableAt > Date.now()) {
    nameNotice(new Date(availableAt).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul' }) + ' 이후 이름을 다시 수정할 수 있습니다.');
    return;
  }
  if (!confirm('이름은 7일에 한 번만 수정할 수 있습니다. 지금 수정하면 변경한 시점부터 7일 후에 다시 수정할 수 있습니다.\n계속하시겠습니까?')) return;
  var next = prompt('새 이름을 입력하세요. 한글과 숫자만, 최대 12자입니다.', me.name);
  if (next === null) return;
  next = next.trim();
  if (!/^[가-힣0-9]{1,12}$/.test(next)) {
    nameNotice('이름은 한글과 숫자만 사용해 12자 이내로 입력하세요.');
    return;
  }
  if (next === me.name) { nameNotice('현재 사용 중인 이름과 같습니다.'); return; }
  var r = await sb.rpc('update_my_name', { p_name: next });
  if (r.error) {
    var nameError = msgOf(r.error);
    if (nameError.indexOf('username_taken') >= 0) nameNotice('이미 사용 중인 이름입니다. 다른 이름을 입력하세요.');
    else if (nameError.indexOf('name_change_cooldown:') >= 0) nameNotice(nameError.split('name_change_cooldown:')[1].trim() + ' 이후 이름을 다시 수정할 수 있습니다.');
    else nameNotice('이름을 수정하지 못했습니다.');
    return;
  }
  me.name = next; me.nameChangedAt = r.data && r.data.username_changed_at || new Date().toISOString();
  lset('pm_me', me);
  $('myn').textContent = next;
  convs.forEach(function (c) {
    var mine = c.members.get(me.id);
    if (mine) mine.name = next;
  });
  refreshNames(); updateHeader(); renderPanel(); renderLists();
  await reload();
  nameNotice('이름을 수정했습니다. 다음 수정은 7일 후에 가능합니다.');
}
async function kickMember(convId, userId, userName) {
  var c = convs.get(convId);
  if (!c || (!isAdmin() && c.owner !== me.id) || userId === me.id || adminIds.has(userId)) return;
  if (!confirm('"' + userName + '"님을 이 방에서 강퇴할까요?\n강퇴된 사용자는 3일 동안 이 방에 다시 입장할 수 없습니다.')) return;
  var result = isAdmin()
    ? await sb.rpc('admin_kick_member', { p_conv: convId, p_user: userId })
    : await sb.rpc('kick_room_member', { p_conv: convId, p_user: userId });
  if (result.error) {
    var message = msgOf(result.error);
    hint(message.indexOf('room_owner_only') >= 0 ? '방장만 강퇴할 수 있습니다.' : '참여자를 강퇴하지 못했습니다.');
    return;
  }
  await reload();
  if (active === convId) renderPanel();
  hint(userName + '님을 방에서 강퇴했습니다.');
}

async function renameRoom() {
  var c = convs.get(active);
  if (!c || c.type === 'direct' || (!isAdmin() && c.owner !== me.id)) return;
  var next = prompt('새 방 이름을 입력하세요. (최대 30자)', c.name);
  if (next === null) return;
  next = next.trim();
  if (!next || next.length > 30) { hint('방 이름은 1~30자로 입력하세요.'); return; }
  var r = await sb.rpc('rename_room', { p_conv: c.id, p_name: next });
  if (r.error) { hint('방 이름을 수정하지 못했습니다.'); return; }
  c.name = next; updateHeader(); renderLists(); renderOpenRooms();
  await reload();
  hint('방 이름을 수정했습니다.');
}
async function adminDeleteMessage(m) {
  if (!isAdmin() || !m || !m.id) return;
  if (!confirm('이 메시지를 모든 참여자에게서 삭제할까요?')) return;
  if ((m.message_type === 'image' || m.message_type === 'audio') && m.storage_path) {
    var removed = await sb.storage.from(m.message_type === 'audio' ? AUDIO_BUCKET : BUCKET).remove([m.storage_path]);
    if (removed.error) { hint(m.message_type === 'audio' ? '음성 파일 삭제에 실패했습니다.' : '사진 파일 삭제에 실패했습니다.'); return; }
  }
  var r = await sb.rpc('admin_delete_message', { p_message: m.id });
  if (r.error) { hint('메시지를 삭제하지 못했습니다.'); return; }
  var cid = m.conversation_id;
  if (active === cid) openChat(cid);
  hint('메시지를 삭제했습니다.');
}

async function deleteRoomPhotos() {
  var c = convs.get(active);
  if (!c || c.id !== PHOTO_CLEANUP_ROOM_ID || c.owner !== me.id) return;
  if (!confirm('"' + c.name + '" 방에 첨부된 사진을 모두 삭제할까요?\n\n사진 파일은 복구할 수 없습니다. 채팅 기록에는 "사진이 삭제되었습니다."라고 표시됩니다.')) return;

  $('rph').disabled = true; setButtonBusy($('rph'), true);
  try {
    var listing = await sb.storage.from(BUCKET).list(c.id, { limit: 1000 });
    if (listing.error) {
      hint('사진 목록을 불러오지 못했습니다. 다시 시도하세요.');
      return;
    }

    var paths = (listing.data || [])
      .filter(function (x) { return x.name && /\.(jpe?g|png|webp|gif)$/i.test(x.name); })
      .map(function (x) { return c.id + '/' + x.name; });

    if (paths.length) {
      var removed = await sb.storage.from(BUCKET).remove(paths);
      if (removed.error) {
        hint('사진 파일을 삭제하지 못했습니다. 방장 권한과 네트워크를 확인하세요.');
        return;
      }
    }

    var marked = await sb.rpc('mark_room_images_deleted', { p_conv: c.id });
    if (marked.error) {
      hint('사진 파일은 삭제했지만 채팅 표시를 정리하지 못했습니다. 새로고침 후 다시 확인하세요.');
      return;
    }

    openChat(c.id);
    hint(paths.length + '개의 사진 파일을 삭제했습니다.');
  } catch (e) {
    hint('사진 삭제 중 오류가 발생했습니다.');
  } finally {
    $('rph').disabled = false; setButtonBusy($('rph'), false);
  }
}

async function roomAction() {
  var c = convs.get(active);
  if (!c || (c.type === 'direct' && !isAdmin())) return;
  if (c.owner !== me.id && !isAdmin()) {
    if (!confirm('"' + c.name + '" 방에서 나갈까요?')) return;
    var leave = await sb.rpc('leave_room', { p_conv: c.id });
    if (leave.error) { hint('방에서 나가지 못했습니다.'); return; }
    showList(); await reload(); return;
  }

  if (!confirm('"' + c.name + '" 대화와 모든 메시지를 삭제합니다. 계속할까요?')) return;
  var phrase = prompt('방을 삭제하려면 아래 문구를 그대로 입력하세요.\n\n삭제하겠습니다');
  if (phrase === null) return;
  if (phrase !== '삭제하겠습니다') { hint('확인 문구가 일치하지 않아 삭제하지 않았습니다.'); return; }

  // 방 이미지도 먼저 Storage API로 삭제한다. 실패하면 대화방 삭제를 진행하지 않는다.
  var listing = await sb.storage.from(BUCKET).list(c.id, { limit: 1000 });
  if (listing.error) { hint('방 사진 목록을 확인하지 못해 삭제하지 않았습니다.'); return; }
  var paths = (listing.data || []).filter(function (x) { return x.name; })
    .map(function (x) { return c.id + '/' + x.name; });
  if (paths.length) {
    var removed = await sb.storage.from(BUCKET).remove(paths);
    if (removed.error) { hint('방 사진 삭제에 실패해 방을 삭제하지 않았습니다.'); return; }
  }

  var r = isAdmin()
    ? await sb.rpc('admin_delete_room', { p_conv: c.id, p_confirmation: phrase })
    : await sb.rpc('delete_room', { p_conv: c.id, p_confirmation: phrase });
  if (r.error) { hint('방을 삭제하지 못했습니다.'); return; }
  showList();
  await reload();
  hint('방과 메시지를 삭제했습니다.');
}

/* ---------- 푸시 알림 (권한 → Service Worker → Push 구독 → 서버 저장) ---------- */
var vapidKey = '', pushBusy = false, nbState = '', lastErr = '', notified = new Set(), toastT = null;

function pushOk() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
function pushOff() { return lget('pm_pushoff', false); }          // 사용자가 직접 끈 기기
function setNst(text, cls) {
  // 성공 상태 문구는 표시하지 않는다. 실패만 짧은 토스트로 알린다.
  if (text && cls === 'bad' && me) toast('알림 설정', text, null);
}
function errMsg(e) {
  var st = e && e.context && e.context.status;
  return st ? 'HTTP ' + st : msgOf(e).slice(0, 80);
}
function stepErr(step, e) { return new Error(step + ' (' + errMsg(e) + ')'); }
function b64u(s) {
  var r = atob((s + '='.repeat((4 - s.length % 4) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  var o = new Uint8Array(r.length);
  for (var i = 0; i < r.length; i++) o[i] = r.charCodeAt(i);
  return o;
}
function toB64u(buf) {
  var b = new Uint8Array(buf), s = '';
  for (var i = 0; i < b.length; i++) s += String.fromCharCode(b[i]);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
async function currentSub() {
  var reg = await navigator.serviceWorker.getRegistration('/');
  return reg ? reg.pushManager.getSubscription() : null;
}
function askPermission() {
  // 권한 요청은 사용자의 클릭 처리 안에서 즉시 호출해야 한다.
  // 구형 callback 인자는 사용하지 않고 표준 Promise 반환값을 사용한다.
  try { return Notification.requestPermission(); }
  catch (e) { return Promise.reject(e); }
}

async function getReg() {
  var reg;
  try { reg = await navigator.serviceWorker.register('/sw.js'); }
  catch (e) { throw stepErr('서비스 워커 등록 실패', e); }
  if (reg.active) return reg;
  try {
    return await Promise.race([navigator.serviceWorker.ready, new Promise(function (_, rej) { setTimeout(function () { rej(new Error('시간 초과')); }, 10000); })]);
  } catch (e) { throw stepErr('서비스 워커 시작 실패', e); }
}
async function getVapidKey() {    // 서버(Vault)의 키가 기준. 서버 호출이 실패할 때만 config.js 값을 쓴다.
  if (vapidKey) return vapidKey;
  var r = await sb.functions.invoke('send-push', { body: { action: 'public-key' } });
  if (!r.error && r.data && r.data.publicKey) { vapidKey = r.data.publicKey; return vapidKey; }
  if (CFG.vapidPublicKey) { vapidKey = CFG.vapidPublicKey; return vapidKey; }
  throw stepErr('VAPID 키 조회 실패', r.error || new Error('응답 없음'));
}
async function ensureSub(reg, key) {
  var sub = await reg.pushManager.getSubscription();
  var opt = { userVisibleOnly: true, applicationServerKey: b64u(key) };
  if (sub && sub.options && sub.options.applicationServerKey && toB64u(sub.options.applicationServerKey) !== key) {
    await sub.unsubscribe(); sub = null;                           // 서버 키와 다른 낡은 구독은 푸시 서비스가 거부한다
  }
  if (sub) return sub;
  try { return await reg.pushManager.subscribe(opt); }
  catch (e) {
    if (e && e.name === 'InvalidStateError') {
      try { var old = await reg.pushManager.getSubscription(); if (old) await old.unsubscribe(); return await reg.pushManager.subscribe(opt); } catch (e2) { e = e2; }
    }
    throw stepErr('Push 구독 생성 실패', e);
  }
}
async function saveSub(sub) {
  var r = await sb.rpc('save_push_subscription', { p_subscription: sub.toJSON() });
  if (r.error) throw stepErr('서버 저장 실패', r.error);
  var c = await sb.from('push_subscriptions').select('id').eq('endpoint', sub.endpoint).maybeSingle();
  if (c.error || !c.data) throw stepErr('서버 저장 확인 실패', c.error || new Error('저장된 구독이 없습니다'));
}

async function enablePush() {     // 권한이 이미 granted 일 때 구독을 만들고 서버에 저장한다
  if (pushBusy) return;
  pushBusy = true; lastErr = '';
  setNst('푸시 구독 중…', 'warn'); $('nb').disabled = true; setButtonBusy($('nb'), true);
  try {
    var reg = await getReg();
    var key = await getVapidKey();
    var sub = await ensureSub(reg, key);
    await saveSub(sub);
    lset('pm_pushoff', false);
  } catch (e) { lastErr = 'Push 구독 실패 — ' + msgOf(e); }
  pushBusy = false;
  setButtonBusy($('nb'), false);
  refreshNb();
}
async function disablePush() {
  pushBusy = true; lastErr = ''; $('nb').disabled = true; setButtonBusy($('nb'), true);
  try {
    var sub = await currentSub();
    if (sub) { await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); await sub.unsubscribe(); }
    lset('pm_pushoff', true);
  } catch (e) { lastErr = '알림을 끄지 못했습니다 — ' + errMsg(e); }
  pushBusy = false;
  setButtonBusy($('nb'), false);
  refreshNb();
}
function onNbClick() {
  if (!pushOk() || pushBusy) return;
  var perm = Notification.permission;
  if (perm === 'denied') {
    toast('알림이 차단되어 있습니다',
      'Chrome 사이트 설정에서 이 사이트의 알림을 허용해야 합니다. 학교 기기 정책으로 차단된 경우에는 관리자의 설정이 필요합니다.', null);
    return;
  }
  if (perm === 'default') {
    pushBusy = true; lastErr = ''; $('nb').disabled = true; setButtonBusy($('nb'), true);
    // await나 다른 비동기 작업을 거치지 않고 클릭 이벤트 안에서 요청한다.
    askPermission().then(function (result) {
      pushBusy = false;
      setButtonBusy($('nb'), false);
      if (result === 'granted') {
        enablePush();
      } else if (result === 'denied') {
        nbState = 'denied';
        $('nb').textContent = '알림 차단됨';
        $('nb').disabled = true;
        toast('알림 권한이 거부되었습니다',
          'Chrome 주소창 왼쪽의 사이트 설정에서 알림 권한을 변경할 수 있습니다. 학교 기기 정책으로 잠겨 있으면 관리자에게 문의해야 합니다.', null);
      } else {
        refreshNb();
        toast('알림 권한을 확인하지 못했습니다',
          'Chrome 주소창의 사이트 설정에서 알림 권한을 확인한 뒤 다시 시도하세요.', null);
      }
    }).catch(function (e) {
      pushBusy = false;
      setButtonBusy($('nb'), false);
      $('nb').disabled = false;
      lastErr = '알림 권한 요청 실패 — ' + msgOf(e);
      refreshNb();
      toast('알림 설정 오류', lastErr, null);
    });
    return;
  }
  if (nbState === 'on') disablePush(); else enablePush();
}
async function refreshNb() {      // 권한 상태 / 구독 상태 / 서버 등록 상태를 구분해서 표시
  var b = $('nb');
  if (!pushOk()) {
    nbState = 'unsupported'; b.hidden = true;
    setNst(window.isSecureContext === false ? '알림은 HTTPS 주소에서만 사용할 수 있습니다.' : '이 브라우저는 푸시 알림을 지원하지 않습니다. (iPhone/iPad는 홈 화면에 추가한 앱에서만 가능)', 'warn');
    return;
  }
  b.hidden = false;
  var perm = Notification.permission;
  if (perm === 'denied') {
    nbState = 'denied'; b.textContent = '알림 차단됨'; b.disabled = true;
    setNst('브라우저 권한 거부됨 — 주소창 왼쪽 자물쇠(사이트 설정) → 알림 → "허용"으로 바꾼 뒤 새로고침하세요.', 'bad');
    return;
  }
  b.disabled = pushBusy;
  if (perm === 'default') {
    nbState = 'default'; b.textContent = '알림 켜기';
    setNst(lastErr || '권한 요청 필요 — "알림 켜기"를 누르세요.', lastErr ? 'bad' : 'warn');
    return;
  }
  var sub = null, saved = false;
  try {
    sub = await currentSub();
    if (sub) { var c = await sb.from('push_subscriptions').select('id').eq('endpoint', sub.endpoint).maybeSingle(); saved = !!c.data; }
  } catch (e) {}
  if (perm !== Notification.permission) return refreshNb();        // 확인하는 사이 권한이 바뀐 경우
  if (sub && saved) {
    nbState = 'on'; b.textContent = '알림 끄기';
    if (lastErr) setNst(lastErr, 'bad');
  } else if (sub) {
    nbState = 'unsaved'; b.textContent = '알림 켜기';
    setNst(lastErr || 'Push 구독 실패 — 서버에 등록되지 않았습니다. "알림 켜기"로 다시 시도하세요.', 'bad');
  } else if (pushOff()) {
    nbState = 'off'; b.textContent = '알림 켜기';
    setNst(lastErr || '알림이 꺼져 있습니다.', lastErr ? 'bad' : '');
  } else {
    nbState = 'nosub'; b.textContent = '알림 켜기';
    setNst(lastErr || '권한은 허용됨 — Push 구독이 필요합니다.', lastErr ? 'bad' : 'warn');
  }
}
async function initPush() {       // 로그인 직후: 권한 팝업은 띄우지 않는다. 이미 허용된 경우에만 조용히 구독을 맞춘다.
  if (!pushOk()) { refreshNb(); return; }
  if (!initPush.bound) {
    initPush.bound = true;
    navigator.serviceWorker.addEventListener('message', function (e) {
      var d = e.data || {};
      if (d.type === 'open') openById(d.c);                        // 알림 클릭 → 해당 방으로
      else if (d.type === 'viewing?' && e.ports && e.ports[0]) e.ports[0].postMessage({ viewing: viewing(d.c) });
    });
    try { navigator.permissions.query({ name: 'notifications' }).then(function (st) { st.onchange = function () { if (me) refreshNb(); }; }); } catch (e) {}
  }
  await new Promise(function (r) { setTimeout(r, 3000); });       // 첫 화면 요청이 끝난 뒤에 처리한다
  if (!me) return;
  if (Notification.permission === 'granted' && !pushOff()) enablePush();
  else { try { await getReg(); } catch (e) {} refreshNb(); }       // Service Worker 는 항상 등록해 둔다
}
/* 앱이 열려 있을 때의 알림 (Realtime 으로 받은 새 메시지). 같은 tag 를 써서 서버 푸시와 합쳐진다. */
function kickPush(id) {           // 보낸 사람 앱이 서버에 알림 발송을 요청 (DB 트리거가 막혀도 알림이 가도록). 서버가 중복을 걸러낸다.
  try { sb.functions.invoke('send-push', { body: { message_id: id } }).then(noop, noop); } catch (e) {}
}
function toast(title, body, cid) {
  var t = $('toast');
  t.replaceChildren(el('b', null, title), document.createTextNode(body));
  t.hidden = false;
  t.onclick = function () { t.hidden = true; openById(cid); };
  clearTimeout(toastT);
  toastT = setTimeout(function () { t.hidden = true; }, 5000);
}
async function notifyIncoming(c, m) {
  if (notified.has(m.id) || pushOff()) return;
  notified.add(m.id);
  if (notified.size > 300) notified.delete(notified.values().next().value);
  var sender = nameOf(c, m.sender_id);
  var title = (c.type === 'open' || c.type === 'group') ? sender + ' · ' + c.name : sender;
  var body = m.message_type === 'image' ? '사진을 보냈습니다.' : m.message_type === 'gif' ? 'GIF를 보냈습니다.' : m.message_type === 'audio' ? '음성 메시지를 보냈습니다.' : String(m.content).replace(/\s+/g, ' ').trim().slice(0, 80);
  var done = false;
  if (pushOk() && Notification.permission === 'granted') {
    try {
      var reg = await navigator.serviceWorker.getRegistration('/');
      if (reg) {
        var ex = await reg.getNotifications({ tag: m.id });          // 서버 푸시가 먼저 표시했다면 다시 띄우지 않는다
        if (!ex.length) await reg.showNotification(title, { body: body, tag: m.id, data: { c: c.id } });
        done = true;
      }
    } catch (e) {}
  }
  if (!done && !document.hidden) toast(title, body, c.id);          // 권한이 없을 때의 앱 안 알림
}

/* ---------- 기타 ---------- */
function openById(id) {
  if (!id || !UUID_RE.test(id)) return;
  if (active === id) { scheduleRead(); return; }
  if (convs.has(id)) openChat(id); else { pendingOpen = id; scheduleReload(); }
}
function copyText(text, b) {
  var old = b ? b.textContent : '';
  var ok = function () {
    if (b) { b.textContent = '복사됨'; setTimeout(function () { b.textContent = old; }, 1200); }
    else toast('내 코드', '4자리 코드가 복사되었습니다.', null);
  };
  var fb = function () {
    var t = document.createElement('textarea'); t.value = text; document.body.appendChild(t); t.select();
    try { document.execCommand('copy'); ok(); } catch (e) {}
    document.body.removeChild(t);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(ok, fb);
  else fb();
}
function resetState() {
  if (chan) { try { sb.removeChannel(chan); } catch (e) {} chan = null; }
  if (presenceChan) { try { sb.removeChannel(presenceChan); } catch (e) {} presenceChan = null; }
  onlineUsers = new Set();
  clearTimeout(openReloadT); openReloadT = null; listDirty = false; lastLoadAt = 0;
  try { sessionStorage.removeItem(URL_STORE); } catch (e) {}
  clearTimeout(rlT); clearTimeout(pendingRead); pendingRead = null;
  convs = new Map(); openRooms = []; reqs = []; shown = new Map(); outbox = new Map(); urls = new Map(); queued = [];
  active = null; me = null; loadTok++; firstLoading = false; pendingOpen = null; panelOpen = false;
  reactionsByMessage = new Map(); clearReplyInput(); hideMentionMenu();
  msEl.replaceChildren();
  $('fl').replaceChildren(); $('rl').replaceChildren(); $('cl').replaceChildren(); $('rql').replaceChildren();
  vapidKey = ''; lastErr = ''; nbState = ''; notified = new Set(); $('toast').hidden = true;
  document.title = '서고챗';
}
/* ---------- 시작 ---------- */
function showReg(msg) {
  $('app').hidden = true;
  $('reg').hidden = false;
  $('go').disabled = false; setButtonBusy($('go'), false);
  $('rs').textContent = msg || '';
  $('nm').focus();
}
function regError(e) {
  var s = msgOf(e).toLowerCase();
  if (s.indexOf('anonymous') >= 0 && s.indexOf('disabled') >= 0) return '익명 로그인이 꺼져 있습니다. Supabase에서 Anonymous Sign-ins 를 켜 주세요.';
  if (s.indexOf('rate') >= 0 || s.indexOf('429') >= 0) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
  if (s.indexOf('fetch') >= 0 || s.indexOf('network') >= 0) return '서버에 연결하지 못했습니다. 네트워크를 확인하세요.';
  if (s.indexOf('username_taken') >= 0 || s.indexOf('profiles_username') >= 0) return '이미 사용 중인 이름입니다. 다른 이름을 입력하세요.';
  if (s.indexOf('codes_exhausted') >= 0) return '사용 가능한 코드가 없습니다.';
  return '가입하지 못했습니다. 다시 시도하세요.';
}
async function register(name) {
  var rs = $('rs'), go = $('go');
  go.disabled = true; setButtonBusy(go, true); rs.textContent = '연결 중…';
  try {
    var s = (await sb.auth.getSession()).data.session;
    if (!s) { var a = await sb.auth.signInAnonymously(); if (a.error) throw a.error; }
    var r = await sb.rpc('create_profile', { p_name: name });   // 서버가 4자리 코드를 원자적으로 발급
    if (r.error) throw r.error;
    var p = Array.isArray(r.data) ? r.data[0] : r.data;
    me = { id: p.id, name: p.username, code: p.user_code, nameChangedAt: p.username_changed_at || null };
    lset('pm_me', me); lset('pm_had', true);
    setButtonBusy(go, false);
    enter();
  } catch (e) {
    setButtonBusy(go, false);
    rs.textContent = regError(e);
    go.disabled = false;
  }
}
function enter() {
  $('reg').hidden = true;
  $('app').hidden = false; $('app').inert = false;
  setAdminName($('myn'), me.id, me.name);
  $('myc').textContent = me.code;
  if ($('listSkeleton')) $('listSkeleton').hidden = false;
  renderLists(); renderReqs();
  setNet(false, '서버 연결 중…');
  var c = new URLSearchParams(location.search).get('c');        // 알림을 눌러 새로 열린 경우
  if (c && UUID_RE.test(c)) pendingOpen = c;
  if (c) history.replaceState(null, '', location.pathname);
  startRealtime();
  startPresence();
  reload();
  initPush();
}

async function start() {
  if (!CFG.supabaseUrl || !CFG.supabaseAnonKey || !window.supabase) {
    showReg('Supabase 설정이 없습니다. 환경변수(또는 public/config.js)를 확인하세요. README 8단계 참고');
    $('go').disabled = true;
    return;
  }
  sb = window.supabase.createClient(CFG.supabaseUrl, CFG.supabaseAnonKey, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false }
  });
  sb.auth.onAuthStateChange(function (ev) {                     // 콜백 안에서는 supabase 호출 금지
    if (ev === 'SIGNED_OUT' && me) {
      resetState();
      showReg('로그인 정보가 사라졌습니다. 이름을 입력하면 새 계정이 만들어집니다. (익명 계정은 복구할 수 없습니다)');
    }
  });
  try { if (navigator.storage && navigator.storage.persist) navigator.storage.persist(); } catch (e) {}   // 브라우저가 로그인 정보를 임의로 지우지 않도록 요청

  var s = (await sb.auth.getSession()).data.session;
  if (!s) {
    showReg(lget('pm_had', false) ? '이전 계정의 로그인 정보가 없습니다. 이름을 입력하면 새 계정이 만들어집니다. (브라우저 데이터를 지웠거나 기기를 바꾸면 익명 계정은 복구할 수 없습니다)' : '');
    return;
  }
  // 이 기기에 저장된 내 프로필이 현재 로그인과 같으면 바로 들어가고, 서버 확인은 뒤에서 한다.
  var cached = lget('pm_me', null), entered = false;
  if (cached && cached.id === s.user.id && cached.name && cached.code) { me = cached; entered = true; enter(); }
  var r = await sb.from('profiles').select('id,username,user_code,username_changed_at').eq('id', s.user.id).maybeSingle();
  if (entered && (!me || me.id !== s.user.id)) return;             // 확인하는 사이 로그아웃된 경우
  if (r.error) {
    if (!entered) showReg('서버에 연결하지 못했습니다. 네트워크를 확인하고 새로고침하세요.');
    return;
  }
  if (!r.data) {
    if (entered) resetState();
    await sb.auth.signOut({ scope: 'local' });
    try { localStorage.removeItem('pm_me'); } catch (e) {}
    lset('pm_had', false);
    showReg('');
    return;
  }
  me = { id: r.data.id, name: r.data.username, code: r.data.user_code, nameChangedAt: r.data.username_changed_at || null };
  lset('pm_me', me);
  if (!entered) enter();
  else { setAdminName($('myn'), me.id, me.name); $('myc').textContent = me.code; }
}

function init() {
  msEl = $('ms'); inp = $('inp');
  initTheme();
  restoreUrls();
  $('themeSide').addEventListener('click', toggleTheme);
  $('themeChat').addEventListener('click', toggleTheme);

  var nameInput = $('nm');
  // 영문 키보드 상태에서도 입력은 그대로 두고, 시작 버튼을 눌렀을 때 한글 규칙을 검사한다.
  $('rf').addEventListener('submit', function (e) {
    e.preventDefault();
    var name = nameInput.value.trim();
    if (!/^[가-힣0-9]{1,12}$/.test(name)) {
      $('rs').textContent = '한글과 숫자만 사용할 수 있습니다. 한글 입력 상태를 확인하세요.';
      nameInput.focus();
      return;
    }
    register(name);
  });
  $('myc').addEventListener('click', function () { copyText(me.code, null); });
  $('myc').addEventListener('keydown', function (e) {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); copyText(me.code, null); }
  });
  $('nameb').addEventListener('click', editMyName);

  $('fh').addEventListener('click', function () { toggleListSection('friends'); });
  $('rh').addEventListener('click', function () { toggleListSection('openRooms'); });
  $('nb').addEventListener('click', onNbClick);
  $('addb').addEventListener('click', function () {
    var p = $('addp'); p.hidden = !p.hidden;
    if (!p.hidden) { $('roomp').hidden = true; $('joinp').hidden = true; say(''); $('ac').focus(); }
  });
  $('roomb').addEventListener('click', function () {
    var p = $('roomp'); p.hidden = !p.hidden;
    if (!p.hidden) { $('addp').hidden = true; $('joinp').hidden = true; rsay(''); $('rn').focus(); }
  });
  $('joinb').addEventListener('click', function () {
    var p = $('joinp'); p.hidden = !p.hidden;
    if (!p.hidden) { $('addp').hidden = true; $('roomp').hidden = true; jsay(''); $('rc').focus(); }
  });
  $('roomClose').addEventListener('click', function () { $('roomp').hidden = true; });
  $('joinClose').addEventListener('click', function () { $('joinp').hidden = true; });
  $('ac').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 4); });
  $('addp').addEventListener('submit', function (e) { e.preventDefault(); doAdd(); });
  $('rmk').addEventListener('submit', function (e) { e.preventDefault(); doCreateOpenRoom(); });
  $('gmk').addEventListener('submit', function (e) { e.preventDefault(); doCreateCodeRoom(); });
  $('cjn').addEventListener('submit', function (e) { e.preventDefault(); joinCodeRoom(); });
  $('rc').addEventListener('input', function () { this.value = this.value.replace(/\D/g, '').slice(0, 6); });
  $('rnm').addEventListener('click', renameRoom);
  $('rph').addEventListener('click', deleteRoomPhotos);
  $('pb').addEventListener('click', function () {
    var p = $('pl'); panelOpen = p.hidden;
    p.hidden = !panelOpen;
    if (panelOpen) renderPanel();
  });
  $('lv').addEventListener('click', roomAction);
  $('replyClear').addEventListener('click', clearReplyInput);
  $('at').addEventListener('click', function () { $('fi').click(); });
  $('gifb').addEventListener('click', openGifPicker);
  $('voiceb').addEventListener('click', toggleVoiceRecording);
  $('voiceCancel').addEventListener('click', function () { stopVoiceRecording(true); });
  $('voiceSend').addEventListener('click', finishVoiceRecording);
  $('gifClose').addEventListener('click', closeGifPicker);
  $('gifPicker').addEventListener('click', function (e) { if (e.target === $('gifPicker')) closeGifPicker(); });
  $('gifSearchBtn').addEventListener('click', searchGifs);
  $('gifQuery').addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); searchGifs(); } });
  $('gifMore').addEventListener('click', function () { fetchGifs(false); });
  $('fi').addEventListener('change', function () {
    var f = this.files && this.files[0];
    this.value = '';
    if (f) sendImage(f);
  });
  $('lb').addEventListener('click', closeLb);
  document.addEventListener('pointerdown', function (e) {
    var target = e.target;
    if (!$('addp').hidden && !$('addp').contains(target) && !$('addb').contains(target)) $('addp').hidden = true;
    if (!$('roomp').hidden && !$('roomp').contains(target) && !$('roomb').contains(target)) $('roomp').hidden = true;
    if (!$('joinp').hidden && !$('joinp').contains(target) && !$('joinb').contains(target)) $('joinp').hidden = true;
    if (panelOpen && !$('pl').contains(target) && !$('pb').contains(target)) { $('pl').hidden = true; panelOpen = false; }
    if (!$('mentionMenu').hidden && target !== inp && !$('mentionMenu').contains(target)) hideMentionMenu();
    if (openPicker && !openPicker.box.contains(target) && !openPicker.btn.contains(target)) closePicker();
  });
  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Escape') return;
    if (!$('lb').hidden) closeLb();
    if (!$('gifPicker').hidden) closeGifPicker();
    $('addp').hidden = true; $('roomp').hidden = true; $('joinp').hidden = true;
    $('pl').hidden = true; panelOpen = false; hideMentionMenu();
    closePicker();
    if (voiceRecorder && voiceRecorder.state === 'recording') stopVoiceRecording(true);
  });
  $('cf').addEventListener('submit', function (e) { e.preventDefault(); sendText(); inp.focus(); });
  inp.addEventListener('input', function () { fitInput(); updateMentionMenu(); });
  inp.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') hideMentionMenu();
    if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) {
      e.preventDefault();
      if (!$('mentionMenu').hidden) { var first = $('mentionMenu').querySelector('button'); if (first) first.click(); }
      else sendText();
    }
  });
  msEl.addEventListener('scroll', function () {
    stick = msEl.scrollHeight - msEl.scrollTop - msEl.clientHeight < 80;
    if (msEl.scrollTop < 80) loadOlder();
  }, { passive: true });
  $('bk').addEventListener('click', function () {
    if (history.state && history.state.chat) history.back(); else showList();
  });
  window.addEventListener('popstate', function () { if (active) showList(); });

  document.addEventListener('visibilitychange', function () {
    if (!document.hidden && me) onVisible();
  });
  window.addEventListener('focus', function () { if (me) scheduleRead(); });
  window.addEventListener('online', function () { if (me) sync(); });
  window.addEventListener('offline', function () { if (me) setNet(false, '오프라인'); });

  start();
}
init();
})();
