import { Platform } from '../../shared/constants.js';

/**
 * QQ 音乐数据服务
 * 使用 QQ 音乐公开 Web 接口，仅供本地个人学习使用。
 * 已选用当前可用的端点：
 *   - smartbox_new.fcg                         关键字搜索（歌手/歌曲联想）
 *   - musicu CgiGetTrackInfo                    批量歌曲详情（补全专辑/时长）
 *   - musicu GetSingerSongList                  歌手全部歌曲
 *   - fcg_v8_singer_album.fcg                   歌手专辑列表
 *   - musicu GetAlbumSongList                   专辑内歌曲
 *   - musicu uniform_get_Dissinfo              歌单解析
 * 若官方调整接口，集中在此模块维护即可。
 */

const COMMON_HEADERS = {
  'User-Agent':
    'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
  Referer: 'https://y.qq.com/',
};

const MUSICU = 'https://u.y.qq.com/cgi-bin/musicu.fcg';

async function getJSON(url, options = {}) {
  const res = await fetch(url, {
    headers: { ...COMMON_HEADERS, ...(options.headers || {}) },
    method: options.method || 'GET',
    body: options.body,
    // 可选超时（毫秒）：批量反查专辑 mid 等场景需要，避免个别请求挂起拖慢整体
    signal: options.timeout ? AbortSignal.timeout(options.timeout) : undefined,
  });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    // JSONP/非标准 JSON：去掉回调包裹再试一次
    const cleaned = text
      .replace(/^[^({]*\(/, (m) => (m.endsWith('(') && m.length > 1 ? '' : m))
      .replace(/\);?\s*$/, '');
    try {
      return JSON.parse(cleaned);
    } catch {
      throw new Error('QQ音乐接口返回解析失败');
    }
  }
}

/** 调用 musicu 统一接口 */
async function musicu(module, method, param) {
  const data = { comm: { ct: 24, cv: 0 }, req: { module, method, param } };
  const url = `${MUSICU}?format=json&data=${encodeURIComponent(JSON.stringify(data))}`;
  const json = await getJSON(url);
  return json?.req?.data || {};
}

/** 将各种来源的原始歌曲对象归一化 */
function normalizeSong(raw = {}) {
  const singerArr = raw.singer || raw.singers || [];
  const singerNames = Array.isArray(singerArr)
    ? singerArr.map((s) => s.name || s.title).filter(Boolean).join(' / ')
    : typeof singerArr === 'string'
    ? singerArr
    : '';
  const singerMid =
    Array.isArray(singerArr) && singerArr[0] ? singerArr[0].mid || '' : '';
  const album = raw.album || {};
  const albumName =
    (album && typeof album === 'object' ? album.name || album.albumname : album) ||
    raw.albumname ||
    '';
  const albumMid =
    (album && typeof album === 'object' ? album.mid || album.albummid : '') ||
    raw.albummid ||
    '';
  const file = raw.file || {};
  const hires = Number(file.size_hires || file.hires || 0) > 0;
  const lossless = Number(file.size_flac || file.flac || 0) > 0;
  return {
    song_mid: raw.mid || raw.songmid || raw.songMID || '',
    song_id: raw.id || raw.songid || 0,
    name: raw.name || raw.songname || raw.title || '',
    singer: singerNames,
    singer_mid: singerMid,
    album: albumName,
    album_mid: albumMid,
    duration: raw.interval || raw.duration || 0,
    hires,
    lossless,
    source: Platform.QQ_MUSIC,
  };
}

// 低质量 / 非原唱版本关键词（排到后面）
const DEMOTE_KW = [
  '纯音乐', '伴奏', '演奏版', '演奏', '旋律', 'remix', 'dj', '钢琴版', '钢琴',
  '八音盒', 'live', '现场', '翻自', 'cover', '和声', '吉他', '口琴', '纯享',
  'instrumental', 'karaoke', '清唱', '童声', '慢摇',
];

/** 综合音质排序：高音质优先，纯音乐/伴奏/现场等靠后（稳定排序保留原相关度顺序） */
function rankByQuality(songs) {
  const score = (s) => {
    let sc = 0;
    if (s.hires) sc += 4;
    else if (s.lossless) sc += 2;
    const t = `${s.name} ${s.album}`.toLowerCase();
    if (DEMOTE_KW.some((k) => t.includes(k.toLowerCase()))) sc -= 10;
    return sc;
  };
  return songs
    .map((s, i) => ({ s, i, sc: score(s) }))
    .sort((a, b) => (b.sc - a.sc) || (a.i - b.i))
    .map((x) => x.s);
}

/** 批量获取歌曲详情（补全专辑/时长） */
async function getTrackInfoByIds(ids = []) {
  const numIds = ids.map((x) => Number(x)).filter((x) => x > 0);
  if (numIds.length === 0) return {};
  const data = await musicu('music.trackInfo.UniformRuleCtrl', 'CgiGetTrackInfo', {
    ids: numIds,
    types: numIds.map(() => 0),
  });
  const map = {};
  for (const t of data.tracks || []) {
    map[t.id] = normalizeSong(t);
  }
  return map;
}

/** smartbox 联想搜索（命中歌手 + 少量歌曲，作为兜底） */
async function smartbox(keyword) {
  const url =
    'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&utf8=1&key=' +
    encodeURIComponent(keyword);
  const json = await getJSON(url);
  const d = json?.data || {};
  const songItems = d.song?.itemlist || [];
  const singerItems = d.singer?.itemlist || [];

  let detailMap = {};
  try {
    detailMap = await getTrackInfoByIds(songItems.map((s) => s.id));
  } catch {
    /* 补全失败则使用基础信息 */
  }
  const songs = songItems.map((s) => {
    const detail = detailMap[s.id];
    if (detail && detail.name) return { ...detail, song_mid: detail.song_mid || s.mid };
    return normalizeSong({ mid: s.mid, id: s.id, name: s.name, singer: s.singer });
  });
  const singer = singerItems[0]
    ? { mid: singerItems[0].mid, name: singerItems[0].name }
    : null;
  return { songs, singer };
}

// 精选集 / 合辑 / 节目版关键词——同名歌曲中优先过滤这类版本
const COMPILATION_KW = [
  // 精选集 / 合辑
  '精选', '精选集', 'best of', 'greatest hits', 'collection', 'anthology',
  '合辑', '金曲', '全集', '全纪录', '音乐全集', 'i am gloria', 'the best',
  // 节目版
  '我是歌手', '歌手', '中国新说唱', '说唱', '好声音', '超级女声', '快乐男声',
  '明日之子', '创造营', '青春有你', '浪姐', '披荆斩棘', '乘风破浪',
  '王牌对王牌', '王牌', '综艺', '节目', '晚会', '春晚', '演唱会录音',
  '第1期', '第2期', '第3期', '第4期', '第5期', '第6期', '第7期', '第8期',
  '第9期', '第10期', '第11期', '第12期', '半决赛', '总决赛',
];

/**
 * 歌曲去重。
 * mode='name'（歌手页默认）：同歌手下按歌名去重，精选集/节目版版本靠后则被覆盖掉，
 *   保留第一个非精选集版本，若全是精选集则保留第一个。
 * mode='name+singer'（搜索页）：按歌名+歌手去重，保留非精选集版本。
 */
function deduplicateByAlbum(songs, mode = 'name+singer') {
  const isCompilation = (s) => {
    const a = (s.album || '').toLowerCase();
    return COMPILATION_KW.some((kw) => a.includes(kw));
  };
  const key = (s) => mode === 'name' ? s.name : `${s.name}__${s.singer}`;

  const groups = new Map();
  const order = [];
  for (const s of songs) {
    const k = key(s);
    if (!groups.has(k)) { groups.set(k, []); order.push(k); }
    groups.get(k).push(s);
  }
  const result = [];
  for (const k of order) {
    const group = groups.get(k);
    if (group.length === 1) { result.push(group[0]); continue; }
    const nonComp = group.filter((s) => !isCompilation(s));
    result.push(nonComp.length > 0 ? nonComp[0] : group[0]);
  }
  return result;
}

/**
 * 完整搜索：QQ 音乐网页/客户端搜索接口。
 *
 * 【2026-12-08 实测】该端点（soso/fcgi-bin/search_for_qq_cp）对无签名请求已失效：
 * 返回 HTTP 500 + 空响应体，且**挂 5 秒才超时**——单次调用就把搜索页和推荐页
 * 拖到 5 秒以上。
 *
 * 处理：默认 1.5 秒硬超时快速失败，由 smartbox 兜底。
 * 可选熔断（circuit=true，仅搜索页这条对延迟敏感的路径启用）：请求失败后
 * 10 分钟内直接跳过该端点，避免每次搜索都白等一次超时。
 *
 * 【为什么熔断默认关闭】熔断状态是模块级共享的，一旦打开会跳过所有后续调用——
 * 包括单元测试里 stub 掉 fetch 的 mock 场景（mock 本可返回有效数据，却被判为
 * 端点不可用，2026-12-08 实测导致 fill-album-mids 测试失败）。后台批量任务
 * （lookupAlbumMid）不应被熔断影响，因此只在调用方显式要求时才启用。
 */
let _fullSearchDownUntil = 0;
const FULL_SEARCH_COOLDOWN = 10 * 60 * 1000;

async function fullSearch(keyword, num = 30, { timeout, circuit = false } = {}) {
  if (circuit && Date.now() < _fullSearchDownUntil) return { songs: [], singer: null };
  const url =
    'https://c.y.qq.com/soso/fcgi-bin/search_for_qq_cp?' +
    new URLSearchParams({ w: keyword, n: String(num), format: 'json', p: '1' }).toString();
  let json;
  try {
    json = await getJSON(url, { timeout: timeout || 1500 });
  } catch {
    // 超时 / 网络异常 / HTTP 500：该端点当前不可用
    if (circuit) _fullSearchDownUntil = Date.now() + FULL_SEARCH_COOLDOWN;
    return { songs: [], singer: null };
  }
  const list = json?.data?.song?.list || [];
  const songs = list.map((s) => normalizeSong({
    mid: s.songmid,
    id: s.songid,
    name: s.songname,
    singer: s.singer,
    album: s.albumname,
    albummid: s.albummid,
    interval: s.interval,
  }));
  return { songs, singer: null };
}

/**
 * 关键字搜索：返回歌曲列表 + 命中歌手
 * 策略：
 *   1. fullSearch（song_for_qq_cp）拿歌曲列表，smartbox 拿歌手候选
 *   2. 置信度校验：候选歌手名必须出现在 fullSearch/smartbox 歌曲结果的
 *      singer 字段中（否则视为 smartbox 假匹配，如"外婆"→"外婆的彭湖湾"）
 *   3. 通过校验 → GetSingerSongList 歌手完整歌曲 + 前端翻页
 *   4. 未通过 / 无歌手 → fullSearch 关键词搜索结果
 *   5. 兜底退化到 smartbox 联想结果
 *   最终对结果做精选集去重 + 音质排序
 */
export async function searchSongs(keyword) {
  const [full, sb] = await Promise.all([
    // circuit: true —— 用户主动搜索对延迟敏感，端点失效后不再每次白等一次超时
    fullSearch(keyword, 30, { circuit: true }).catch(() => ({ songs: [], singer: null })),
    smartbox(keyword).catch(() => ({ songs: [], singer: null })),
  ]);

  let singer = (full.singer?.mid ? full.singer : null) || (sb.singer?.mid ? sb.singer : null);
  let songs;
  let total;
  let hasMore;

  if (singer && singer.mid) {
    // 置信度校验：猜出的歌手名是否出现在关键词搜索结果的歌手字段里？
    // fullSearch/smartbox 返回的歌曲已经按关键词相关性排序，这些歌曲的
    // 歌手字段是可信的——如果猜出的歌手名不在其中，说明是 smartbox
    // 将包含关键词的怪异艺人名（如"外婆的彭湖湾"）误识别为命中歌手。
    const singerName = (singer.name || '').toLowerCase().trim();
    const searchSongs = full.songs.length > 0 ? full.songs : sb.songs;
    const keywordMatchesSingerInResults = singerName && searchSongs.some((s) => {
      const songSingers = (s.singer || '').toLowerCase();
      return songSingers.includes(singerName);
    });

    if (keywordMatchesSingerInResults) {
      // 置信度高 → 进入歌手模式
      try {
        const ss = await getSingerSongs(singer.mid, 100, 0);
        songs = ss.songs;
        total = ss.total;
        hasMore = total > 100;
      } catch {
        songs = full.songs.length > 0 ? full.songs : sb.songs;
        total = songs.length; hasMore = false;
      }
    } else {
      // 置信度低 → 假匹配，退回关键词搜索，同时清除误识别的歌手避免前端展示错误歌手卡片
      songs = full.songs.length > 0 ? full.songs : sb.songs;
      total = songs.length; hasMore = false;
      singer = null;
    }
  } else {
    songs = full.songs.length > 0 ? full.songs : sb.songs;
  }

  // 非歌手命中时用实际歌曲数，不支持分页
  if (total === undefined) { total = songs.length; hasMore = false; }

  // 精选集软去重 + 高音质优先
  songs = deduplicateByAlbum(songs);
  songs = rankByQuality(songs);
  return { songs, singer, total, hasMore };
}

/** 导出 deduplicateByAlbum 供歌手页使用 */
export { deduplicateByAlbum };

/**
 * 批量解析歌手 mid（只取 mid，不拉歌曲列表）。
 *
 * 【为什么不用 findSingerMid】findSingerMid 走完整 searchSongs：
 *   1. fullSearch 打已失效的 soso 端点 —— 实测返回 500 且挂 5 秒才超时
 *   2. 命中歌手后再 getSingerSongs(mid, 100) 拉 100 首歌，只为拿一个 mid
 * 单个歌手 ~5.2 秒，统计页 8 个歌手并发仍要 5.4 秒（上游单点慢，不是串行累加）。
 *
 * 本函数直接打 smartbox（实测 56~151ms/个），只读 singer.itemlist，
 * 不触发 getTrackInfoByIds 补全歌曲，也不拉歌手歌曲列表。
 *
 * @param {string[]} names 歌手名数组（会去重、忽略空串）
 * @returns {Promise<Map<string, {mid:string,name:string}>>} 歌手名 → {mid,name}；未命中不入 Map
 */
export async function findSingerMidsBatch(names) {
  const result = new Map();
  const unique = [...new Set((names || []).map((n) => String(n || '').trim()).filter(Boolean))];
  if (unique.length === 0) return result;

  await Promise.all(unique.map(async (name) => {
    try {
      const url =
        'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&utf8=1&key=' +
        encodeURIComponent(name);
      const json = await getJSON(url, { timeout: 3000 });
      const items = json?.data?.singer?.itemlist || [];
      // 优先精确同名（smartbox 首个候选可能是"包含关键词"的怪异艺人名），
      // 否则退回首个候选 —— 与 searchSongs 的置信度策略保持一致但更轻量。
      const exact = items.find((s) => s.name && s.name.toLowerCase() === name.toLowerCase());
      const pick = exact || items[0];
      if (pick && pick.mid) result.set(name, { mid: pick.mid, name: pick.name || name });
    } catch {
      /* 单个失败不影响整体：调用方按缺失处理，前端渲染占位头像 */
    }
  }));
  return result;
}

/**
 * 根据歌手名查找歌手 mid
 */
export async function findSingerMid(name) {
  const { singer } = await searchSongs(name);
  return singer && singer.mid ? singer : null;
}

/**
 * 推荐专用：按歌手名取该歌手的歌曲列表。
 *
 * 【2026-12-08 实测】原实现依赖 DoSearchForQQMusicDesktop，该端点对无签名请求
 * 已全面封禁 —— singer.list / song.list / songlist.list / item_song.list
 * 全部恒为空数组（req.code 仍是 0，不报错），导致推荐页「歌手深度挖掘」这条腿
 * 长期返回 0 首。改用 smartbox（唯一仍可用的搜索端点）取 mid，再拉歌手歌曲。
 *
 * @param {string} name 歌手名
 * @param {number} num 拉取歌曲数
 */
export async function searchSongsForRecommend(name, num = 100) {
  const url =
    'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?format=json&utf8=1&key=' +
    encodeURIComponent(name);
  let items = [];
  try {
    const json = await getJSON(url, { timeout: 3000 });
    items = json?.data?.singer?.itemlist || [];
  } catch {
    return { songs: [], total: 0, singer: null };
  }
  // 优先精确同名，否则首个候选（smartbox 首个候选可能是"包含关键词"的怪异艺人名）
  const singer =
    items.find((s) => s.name && s.name.toLowerCase() === name.toLowerCase()) || items[0];

  if (singer && singer.mid) {
    try {
      const res = await getSingerSongs(singer.mid, num, 0);
      return { songs: res.songs || [], total: res.total || 0, singer };
    } catch {
      return { songs: [], total: 0, singer: null };
    }
  }
  return { songs: [], total: 0, singer: null };
}

/**
 * 获取歌手全部歌曲（支持分页）
 */
export async function getSingerSongs(singerMid, num = 100, begin = 0) {
  const data = await musicu('musichall.song_list_server', 'GetSingerSongList', {
    singerMid,
    order: 1,
    begin,
    num,
  });
  const songList = data.songList || [];
  return {
    total: data.totalNum || songList.length,
    songs: songList.map((it) => normalizeSong(it.songInfo || it)),
  };
}

/**
 * 分批拉取歌手所有歌曲（最多拉取 maxSongs 首，跨多页）
 */
export async function getSingerAllSongs(singerMid, maxSongs = 500) {
  const BATCH = 100;
  let begin = 0;
  let total = Infinity;
  const all = [];
  while (begin < total && all.length < maxSongs) {
    const res = await getSingerSongs(singerMid, BATCH, begin);
    if (res.total) total = Math.min(res.total, maxSongs);
    if (res.songs.length === 0) break;
    all.push(...res.songs);
    begin += BATCH;
  }
  return { total, songs: all };
}

/**
 * 获取歌手专辑列表
 * 返回 { albums: Array, total: number }
 */
export async function getSingerAlbums(singerMid, num = 80, begin = 0) {
  const url =
    'https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_album.fcg?' +
    new URLSearchParams({
      singermid: singerMid,
      order: 'time',
      begin: String(begin),
      num: String(num),
      exclude_japan: '0',
      format: 'json',
      platform: 'yqq',
      needNewCode: '0',
    }).toString();
  const json = await getJSON(url);
  const list = json?.data?.list || [];
  const total = json?.data?.total ?? list.length;
  return {
    albums: list.map((a) => ({
      album_mid: a.albumMID || a.album_mid || a.mid || a.Fmid || '',
      name: a.albumName || a.album_name || a.albumname || '',
      pub_time: a.pubTime || a.pub_time || '',
      singer: a.singerName || a.singer_name || '',
    })),
    total,
  };
}

/**
 * 搜索专辑（t=8 为专辑搜索）
 */
export async function searchAlbums(keyword) {
  const url = `https://c.y.qq.com/soso/fcgi-bin/client_search_cp.fcg?format=json&w=${encodeURIComponent(keyword)}&t=8&n=6`;
  const json = await getJSON(url);
  const list = json?.data?.album?.list || [];
  return list.map((a) => ({
    mid:      a.albumMID || a.album_mid || '',
    name:     a.albumName || a.album_name || a.name || '',
    singer:   a.singerName || a.singer_name || '',
    songCount: a.song_count || 0,
    pubDate:  a.publicTime || '',
  }));
}

/**
 * 获取专辑内全部歌曲 + 完整元数据（简介、公司、风格等）
 */
export async function getAlbumDetail(albumMid) {
  const url =
    'https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg?' +
    new URLSearchParams({
      albummid: albumMid,
      newsong: '1',
      format: 'json',
      platform: 'yqq',
      needNewCode: '0',
    }).toString();
  const json = await getJSON(url);
  const data = json?.data || {};
  const list = data.list || [];
  const albumName = data.name || '';
  return {
    name: albumName,
    desc: data.desc || '',
    company: data.company || '',
    company_new: data.company_new || '',
    genre: data.genre || '',
    lan: data.lan || '',
    aDate: data.aDate || '',
    cur_song_num: data.cur_song_num || list.length,
    songs: list.map((s) => normalizeSong({ ...s, albumname: s.albumname || albumName })),
  };
}

/**
 * 通过歌曲的 album_mid 获取专辑简介（用于播放时展示歌曲背景）
 * 如果歌曲没有 album_mid，尝试用歌名+歌手搜索匹配
 */
export async function getSongAlbumBg(songName, singer, albumMid) {
  if (albumMid) {
    try {
      const detail = await getAlbumDetail(albumMid);
      return { source: 'album', album_name: detail.name, desc: detail.desc, company: detail.company, genre: detail.genre, lan: detail.lan, aDate: detail.aDate };
    } catch {}
  }
  // 没有 album_mid 或获取失败：返回空
  return null;
}

/**
 * 从歌单链接中提取 disstid
 */
export function extractDisstid(input) {
  if (!input) return null;
  const str = String(input).trim();
  if (/^\d{4,}$/.test(str)) return str;
  let m = str.match(/playlist\/(\d+)/);
  if (m) return m[1];
  m = str.match(/[?&]id=(\d+)/);
  if (m) return m[1];
  m = str.match(/disstid=(\d+)/);
  if (m) return m[1];
  m = str.match(/(\d{6,})/);
  return m ? m[1] : null;
}

/**
 * 解析歌单
 */
export async function parsePlaylist(disstid) {
  const data = await musicu('music.srfDissInfo.aiDissInfo', 'uniform_get_Dissinfo', {
    disstid: Number(disstid),
    onlysong: 0,
    song_begin: 0,
    song_num: 1000,
    enc_host_uin: '',
    tag: 1,
    userinfo: 1,
    orderlist: 1,
  });
  const songlist = data.songlist || [];
  return {
    name: data.dirinfo?.title || `歌单 ${disstid}`,
    total: data.total_song_num || songlist.length,
    songs: songlist.map(normalizeSong),
  };
}

/**
 * QQ 音乐排行榜（走 fcg_v8_toplist_cp 接口，稳定可用）
 * topId 对应：
 *   26  - 巅峰榜·热歌
 *   27  - 巅峰榜·新歌
 *   4   - 巅峰榜·流行指数
 *   67  - 听歌识曲榜
 *   62  - 热歌榜（备用）
 */
export async function getTopList(topId = 26, num = 50) {
  const url = `https://c.y.qq.com/v8/fcg-bin/fcg_v8_toplist_cp.fcg?` +
    new URLSearchParams({ topid: String(topId), num: String(num), format: 'json', tpl: '3', page: 'detail', type: 'top' });
  const json = await getJSON(url);
  const songs = (json?.songlist || []).map((item) => normalizeSong(item.data || item));
  return songs.filter((s) => s.name);
}

// ============ 专辑 mid 反查（外源导入歌曲补封面用） ============

/**
 * 专辑 mid 是否「缺失或无效」：
 *   - 空值：Apple Music 导入（无 QQ mid，封面为空）
 *   - 纯数字：网易云导入（写入的是网易云自己的数字专辑 ID，拼 QQ 封面 URL 必然 404）
 * 有效 QQ 专辑 mid 为 14 位 base62 字符串（如 0049MVh824D7bM）。
 */
export function needsAlbumMidFill(mid) {
  return !mid || /^\d+$/.test(String(mid));
}

/**
 * 从 QQ 搜索结果中挑选 album_mid（纯函数，便于单测）
 * 策略：歌名精确匹配（忽略大小写）→ 优先歌手名命中的候选项 → 否则取第一个精确匹配项。
 * 无精确匹配歌名 → ''（宁可没有封面，也不张冠李戴到别的歌）。
 */
export function pickAlbumMid(songs, name, singer = '') {
  const target = String(name || '').trim().toLowerCase();
  if (!target) return '';
  const singerFirst = String(singer || '').split('/')[0].trim();
  const exact = (songs || []).filter((s) => String(s.name || '').trim().toLowerCase() === target);
  if (!exact.length) return '';
  const pick = (singerFirst && exact.find((s) => String(s.singer || '').includes(singerFirst))) || exact[0];
  return pick.album_mid || '';
}

/**
 * 按「歌名 + 歌手」反查 QQ 音乐专辑 mid（Apple / 网易云等外源歌曲补封面用）。
 * 任何失败（超时 / 网络 / 未命中）都返回 ''，不抛异常——调用方无需 try/catch。
 * timeout：单次搜索超时（毫秒），报告页等交互路径需要更短的等待。
 */
export async function lookupAlbumMid(name, singer = '', { timeout = 8000 } = {}) {
  if (!name) return '';
  try {
    const singerFirst = String(singer || '').split('/')[0].trim();
    const keyword = singerFirst ? `${name} ${singerFirst}` : String(name);
    const { songs } = await fullSearch(keyword, 10, { timeout });
    return pickAlbumMid(songs, name, singer);
  } catch {
    return '';
  }
}

/** 简单并发池：按 limit 并发执行 fn，超过 deadline（毫秒时间戳）后不再取新任务 */
async function mapLimit(items, limit, fn, deadline) {
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (true) {
      const k = i++;
      if (k >= items.length) return;
      if (deadline && Date.now() > deadline) return;
      await fn(items[k], k);
    }
  });
  await Promise.all(workers);
}

/**
 * 批量补齐歌曲的 album_mid（原地修改 s.album_mid），返回命中数。
 * 场景：Apple Music / 网易云导入的歌曲在 QQ 体系下缺有效专辑 mid → 歌曲列表 / 播放器封面为空。
 * 实测（33 首 Apple 歌单）：并发 4 路约 2.8s，命中 32/33；单请求失败静默跳过，不阻断导入。
 */
export async function fillAlbumMids(songs, { concurrency = 4, deadlineMs = 20000, logTag = '' } = {}) {
  const targets = (songs || []).filter((s) => s && s.name && needsAlbumMidFill(s.album_mid));
  if (!targets.length) return 0;
  let filled = 0;
  const deadline = deadlineMs > 0 ? Date.now() + deadlineMs : 0;
  await mapLimit(targets, concurrency, async (s) => {
    const mid = await lookupAlbumMid(s.name, s.singer);
    if (mid) { s.album_mid = mid; filled++; }
  }, deadline);
  if (logTag) console.log(`[${logTag}] album_mid 反查：${filled}/${targets.length} 命中`);
  return filled;
}
