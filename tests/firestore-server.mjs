// Stands in for the Firestore server, for tests with the real client: nothing leaves the computer.
const chunk = value => { const text = JSON.stringify(value); return `${text.length}\n${text}`; };
const encode = value => value === null ? { nullValue: null } : Array.isArray(value) ? { arrayValue: { values: value.map(encode) } }
  : typeof value === 'object' ? { mapValue: { fields: encodeFields(value) } } : typeof value === 'number' ? { integerValue: String(value) }
  : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value };
const encodeFields = record => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, encode(value)]));

/**
 * Answers reads from `data[project][collection][id]` the way Firestore streams them, and refuses everything else.
 * `online`: false cuts the connection. `sent`: the body of every request.
 */
export const serveFirestore = async (context, data = {}) => {
  const server = { online: true, sent: [] };
  const channels = new Map();
  await context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), async route => {
    const request = route.request(), url = new URL(request.url());
    if (!server.online || url.hostname !== 'firestore.googleapis.com') return route.abort();
    const headers = { 'access-control-allow-origin': request.headers().origin || '*', 'access-control-allow-credentials': 'true',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*', 'access-control-expose-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    if (request.postData()) server.sent.push(`${decodeURIComponent(url.search)} ${decodeURIComponent(request.postData().replaceAll('+', ' '))}`);
    if (!url.pathname.includes('/Listen/')) return route.abort();
    const sid = url.searchParams.get('SID');
    const answer = body => route.fulfill({ headers: { ...headers, 'content-type': 'text/plain' }, body });
    if (request.method() === 'POST') {
      const id = sid || `s${channels.size + 1}`;
      const channel = channels.get(id) || { queue: [], wake: () => {}, next: 1 };
      channels.set(id, channel);
      for (const [key, value] of new URLSearchParams(request.postData() || '')) {
        const { addTarget, database } = key.endsWith('___data__') ? JSON.parse(value) : {};
        if (!addTarget?.targetId) continue;
        const target = addTarget.targetId, readTime = new Date().toISOString(), time = '2026-01-01T00:00:00.000000Z';
        const put = change => channel.queue.push([channel.next++, [change]]);
        const records = data[database.split('/')[1]] || {};
        const collection = addTarget.query?.structuredQuery.from[0].collectionId;
        const names = collection ? Object.keys(records[collection] || {}).map(id => `${database}/documents/${collection}/${id}`) : addTarget.documents.documents;
        put({ targetChange: { targetChangeType: 'ADD', targetIds: [target] } });
        for (const name of names) {
          const [from, id] = name.split('/').slice(-2), record = records[from]?.[id];
          put(record ? { documentChange: { document: { name, fields: encodeFields(record), createTime: time, updateTime: time }, targetIds: [target] } }
            : { documentDelete: { document: name, readTime, removedTargetIds: [target] } });
        }
        put({ targetChange: { targetChangeType: 'CURRENT', targetIds: [target], resumeToken: 'AA==', readTime } });
        put({ targetChange: { targetChangeType: 'NO_CHANGE', targetIds: [], resumeToken: 'AA==', readTime } });
        channel.wake();
      }
      return answer(chunk(sid ? [1, channel.next - 1, 0] : [[0, ['c', id, '', 8, 12, 30000]]]));
    }
    const channel = channels.get(sid);
    if (!channel) return route.abort();
    if (!channel.queue.length) await new Promise(resolve => { channel.wake = resolve; });
    return answer(chunk(channel.queue.splice(0))).catch(() => {});
  });
  return server;
};
