import { createHash } from 'node:crypto';
// Stands in for the Firestore and Storage servers, for tests with the real client: nothing leaves the computer.
const chunk = value => { const text = JSON.stringify(value); return `${text.length}\n${text}`; };
const encode = value => value === null ? { nullValue: null } : Array.isArray(value) ? { arrayValue: { values: value.map(encode) } }
  : typeof value === 'object' ? { mapValue: { fields: encodeFields(value) } } : typeof value === 'number' ? Number.isInteger(value) ? { integerValue: String(value) } : { doubleValue: value }
  : typeof value === 'boolean' ? { booleanValue: value } : { stringValue: value };
// Search data is asked for by the time it was saved, so that one has to be a time for the client as well.
const encodeFields = record => Object.fromEntries(Object.entries(record).map(([key, value]) => [key, key === 'updatedAt' && typeof value === 'string' ? { timestampValue: value } : encode(value)]));
const decode = value => value.mapValue ? decodeFields(value.mapValue.fields) : value.arrayValue ? (value.arrayValue.values || []).map(decode)
  : 'nullValue' in value ? null : 'integerValue' in value ? Number(value.integerValue) : Object.values(value)[0];
const decodeFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));
/** The names in a field path; those with other characters than letters and digits are quoted. */
const keysOf = path => path.match(/`(?:[^`\\]|\\.)*`|[^.`]+/g).map(key => key[0] === '`' ? key.slice(1, -1).replace(/\\(.)/g, '$1') : key);
const part = value => Buffer.from(JSON.stringify(value)).toString('base64url');
const idToken = user => `${part({ alg: 'none' })}.${part({ user_id: user, sub: user, email: `${user}@example.invalid`, exp: 4e9, iat: 1 })}.x`;
const userOf = token => { try { return JSON.parse(Buffer.from(token.split('.')[1], 'base64url')).sub; } catch { return null; } };
const PIXEL = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** The image in an upload: its second part, after the one that describes it. Undefined where the browser does not show what it sent. */
const uploaded = request => {
  const sent = request.postDataBuffer(), mark = sent && sent.subarray(0, sent.indexOf('\r\n'));
  if (!mark?.length) return undefined;
  const part = sent.subarray(sent.indexOf(mark, mark.length) + mark.length + 2), start = part.indexOf('\r\n\r\n') + 4;
  return { type: /Content-Type: (\S+)/i.exec(part.subarray(0, start).toString())?.[1], body: Buffer.from(part.subarray(start, part.lastIndexOf(mark) - 2)) };
};

// Shared by everyone who is served the same data: when each record last changed, and the stored files.
const archives = new WeakMap();
const archiveOf = data => {
  if (!archives.has(data)) archives.set(data, { versions: new Map(), count: 0, deleted: new Set(), files: new Set(), contents: new Map() });
  return archives.get(data);
};

/** The ids a query asks for: "equal", "in", "contains" and "later than"; history newest first, search data oldest first or by id, with a limit and what comes after the last one. */
const matching = ({ where, orderBy = [], startAt, limit }, records) => {
  const filters = (where?.compositeFilter?.filters ?? (where ? [where] : [])).map(({ fieldFilter: { field, op, value } }) => ({ field: field.fieldPath, op, value: decode(value) }));
  const matches = { EQUAL: (is, value) => is === value, IN: (is, value) => value.includes(is), ARRAY_CONTAINS: (is, value) => is?.includes(value), GREATER_THAN: (is, value) => typeof is === 'string' && Date.parse(is) > Date.parse(value) };
  const ids = Object.keys(records).filter(id => filters.every(({ field, op, value }) => matches[op](records[id][field], value)));
  const [first] = orderBy, most = limit?.value ?? limit;
  if (first?.field.fieldPath === 'updatedAt' || first?.field.fieldPath === '__name__' && most) {
    const timed = first.field.fieldPath === 'updatedAt', values = startAt?.values, compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
    const order = ([a, x], [b, y]) => (timed ? Date.parse(a) - Date.parse(b) : 0) || compare(x, y), place = id => [records[id].updatedAt, id];
    const after = values && [timed ? decode(values[0]) : '', values.at(-1).referenceValue.split('/').at(-1)];
    return ids.sort((a, b) => order(place(a), place(b))).filter(id => !after || order(place(id), after) > 0).slice(0, most);
  }
  if (!orderBy.some(({ field }) => field.fieldPath === 'at')) return ids;
  const key = id => [records[id].at, id], later = ([a, x], [b, y]) => a - b || (x < y ? -1 : x > y ? 1 : 0);
  const [at, last] = startAt?.values ?? [], from = at && [decode(at), last.referenceValue.split('/').at(-1)];
  return ids.sort((a, b) => later(key(b), key(a))).filter(id => !from || later(key(id), from) < 0).slice(0, limit?.value ?? limit);
};

/**
 * Answers reads from `data[project][collection][id]` the way Firestore streams them, and refuses everything else.
 * With `writes`, transactions, queued writes and image files work too; several contexts can share the same `data`.
 * `role` and `personId`: the member record of whoever signs in, unless `data` has one; without a `role` there is none.
 * `deniedLists`: collections nobody may list. `deniedRecords`: collections of which nobody may read a single record; `cutRecords`: the same, but as if the server could not be reached. `online`: false cuts the connection. `denied`: the rules refuse transactions and queued writes.
 * `listed`: gets the name of a collection and the ids a list of it returns, and says whether the connection is cut instead of answering.
 * `late`: gets the collection of a single record that is read, and may return a promise; what was stored when it was asked for is sent after that.
 * `refuse`: gets the body of a commit and says whether it is refused for good. `loseCommit`: 'before' or 'after' it is
 * done, the next commit loses the connection. `delay`: how long every request takes, in ms. `blocked`: pages without a connection. `commits`: who made each one. `written`: every write that was done, as { path, fields } or { path, deleted }. `sent`: the body of
 * every request. `links`: the sign-in links that were sent, as { email, returnTo }, and `openLink(link)` the address it opens; each works once. `files`: the names of the stored images, and `contents` what is in them, as { type, body } by name; without one it is a pixel. Any custom token signs in as the user it names.
 */
export const serveFirestore = async (context, data = {}, { writes = false, role = 'owner', personId = 'me' } = {}) => {
  const archive = archiveOf(data);
  const server = { online: true, denied: false, deniedLists: [], deniedRecords: [], cutRecords: [], listed: null, late: null, links: [], checksums: true, copies: null, refuse: null, loseCommit: null, delay: 0, blocked: new Set(), commits: [], written: [], sent: [], files: archive.files, contents: archive.contents };
  server.openLink = link => { const url = new URL(link.returnTo); for (const [key, value] of Object.entries({ apiKey: 'x', mode: 'signIn', oobCode: link.code, lang: 'en' })) url.searchParams.set(key, value); return url.href; };
  const channels = new Map();
  const place = name => { const [, project] = name.split('/'), [collection, id] = name.split('/').slice(-2); return { records: (data[project] ||= {})[collection] ||= {}, id }; };
  const stamp = count => new Date(Date.UTC(2026, 0, 1) + count * 1000).toISOString();
  const updateTime = name => {
    const { records, id } = place(name), content = JSON.stringify(records[id]), known = archive.versions.get(name);
    if (!known || known.content !== content) archive.versions.set(name, { content, count: ++archive.count });
    return stamp(archive.versions.get(name).count);
  };
  const document = name => { const { records, id } = place(name); return { name, fields: encodeFields(records[id]), createTime: stamp(0), updateTime: updateTime(name) }; };
  const addMember = name => {
    const { records, id } = place(name);
    if (role && name.split('/').at(-2) === 'members') records[id] ??= { role, personId, addedAt: 1, lastSeenAt: Date.now() };
  };
  /** All or nothing, like the real one. Returns what is wrong, or null. */
  const commit = list => {
    for (const { update, delete: removed, verify, currentDocument } of list) {
      const name = update?.name || removed || verify, { records, id } = place(name);
      if (currentDocument?.exists && !records[id]) return { code: 404, status: 'NOT_FOUND', message: 'No document to update' };
      if (currentDocument?.updateTime && (!records[id] || Date.parse(currentDocument.updateTime) !== Date.parse(updateTime(name)))) return { code: 400, status: 'FAILED_PRECONDITION', message: 'Changed meanwhile' };
    }
    for (const { update, updateMask, updateTransforms = [], delete: removed } of list) {
      const { records, id } = place(update?.name || removed || '/////');
      if (update || removed) server.written.push({ path: (update?.name || removed).split('/').slice(-2).join('/'), ...(removed ? { deleted: true } : { fields: decodeFields(update.fields) }) });
      if (removed) { delete records[id]; archive.deleted.add(removed); }
      if (!update) continue;
      const next = decodeFields(update.fields);
      const record = updateMask ? structuredClone(records[id] || {}) : next;
      for (const path of updateMask?.fieldPaths ?? []) {
        const keys = keysOf(path), name = keys.pop();
        const [target, from] = keys.reduce(([to, source], key) => [to[key] ||= {}, source[key] || {}], [record, next]);
        if (name in from) target[name] = from[name]; else delete target[name];
      }
      for (const { fieldPath, appendMissingElements: added, removeAllFromArray: gone, setToServerValue } of updateTransforms) {
        if (setToServerValue) { record[fieldPath] = stamp(archive.count); continue; }
        const values = (added || gone).values.map(decode), has = (array, value) => array.some(item => JSON.stringify(item) === JSON.stringify(value));
        const before = record[fieldPath] || [];
        record[fieldPath] = added ? [...before, ...values.filter(value => !has(before, value))] : before.filter(item => !has(values, item));
      }
      records[id] = record;
    }
    // At once: a change that nobody read yet would otherwise get the same time as the next one.
    for (const { update, delete: removed } of list) if (update || removed) updateTime(update?.name || removed);
    return null;
  };
  const results = (list, updateTime) => list.map(({ updateTransforms }) => ({ updateTime, ...(updateTransforms ? { transformResults: updateTransforms.map(() => ({ nullValue: null })) } : {}) }));
  await context.route(url => url.hostname !== '127.0.0.1' && url.protocol.startsWith('http'), async route => {
    const request = route.request(), url = new URL(request.url());
    const accounts = writes && url.hostname === 'identitytoolkit.googleapis.com';
    const storage = writes && url.hostname === 'firebasestorage.googleapis.com';
    // The function copyScan (functions/src/copyScan.ts), once `server.copies` is a list: it notes what was asked.
    const copying = writes && server.copies && url.hostname.endsWith('.cloudfunctions.net') && url.pathname === '/copyScan';
    if (!server.online || server.blocked.has(request.frame().page()) || !storage && !accounts && !copying && url.hostname !== 'firestore.googleapis.com') return route.abort();
    if (server.delay) await new Promise(resolve => setTimeout(resolve, server.delay));
    const headers = { 'access-control-allow-origin': request.headers().origin || '*', 'access-control-allow-credentials': 'true', 'access-control-allow-methods': 'GET, POST, DELETE',
      'access-control-allow-headers': request.headers()['access-control-request-headers'] || '*', 'access-control-expose-headers': '*' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers });
    const json = (body, status = 200) => route.fulfill({ status, headers, json: body });
    if (accounts) {
      const { token, idToken: known, email, oobCode, continueUrl } = request.postDataJSON();
      const refused = message => json({ error: { code: 400, message, errors: [{ message, domain: 'global', reason: 'invalid' }] } }, 400);
      if (url.pathname.endsWith(':sendOobCode')) { server.links.push({ email, returnTo: continueUrl, code: `code${server.links.length + 1}` }); return json({ email }); }
      if (url.pathname.endsWith(':signInWithEmailLink')) {
        const link = server.links.find(item => item.code === oobCode);
        if (!link || link.used) return refused('INVALID_OOB_CODE');
        if (link.email !== email) return refused('INVALID_EMAIL');
        link.used = true;
        const user = email.split('@')[0];
        return json({ idToken: idToken(user), refreshToken: user, expiresIn: '360000', localId: user, email, isNewUser: true });
      }
      if (url.pathname.endsWith(':signInWithCustomToken')) return json({ idToken: idToken(token), refreshToken: token, expiresIn: '360000' });
      return json({ users: [{ localId: userOf(known), email: `${userOf(known)}@example.invalid`, emailVerified: true }] });
    }
    if (copying) {
      const { photoId, bucket: _bucket, ...pictures } = request.postDataJSON().data, made = `photos/${photoId}/original-scan-${crypto.randomUUID()}`;
      server.copies.push({ photoId, ...pictures });
      if (Object.values(pictures).some(name => !server.files.has(name))) return json({ error: { status: 'NOT_FOUND', message: 'A picture is not there.', details: { lost: true } } }, 404);
      const copy = (from, to) => { server.files.add(to); if (server.contents.has(from)) server.contents.set(to, server.contents.get(from)); return `https://firebasestorage.googleapis.com/v0/b/x/o/${encodeURIComponent(to)}?alt=media&token=token`; };
      return json({ result: { originalUrl: copy(pictures.original, made), ...(pictures.restored ? { restoredUrl: copy(pictures.restored, `${made}-restored`) } : {}) } });
    }
    if (storage) {
      const name = url.searchParams.get('name') || decodeURIComponent(url.pathname.split('/o/')[1] || '');
      if (request.method() === 'GET' && url.searchParams.has('prefix')) return json({ prefixes: [], items: [...server.files].filter(file => file.startsWith(url.searchParams.get('prefix'))).map(file => ({ name: file, bucket: 'x' })) });
      if (request.method() === 'POST') { server.files.add(name); const content = uploaded(request); if (content) server.contents.set(name, content); }
      else if (!server.files.has(name)) return json({ error: { code: 404, message: 'Not Found' } }, 404);
      if (request.method() === 'DELETE') { server.files.delete(name); server.contents.delete(name); return route.fulfill({ status: 204, headers }); }
      const { type, body } = server.contents.get(name) ?? { type: 'image/png', body: PIXEL };
      return url.searchParams.get('alt') === 'media' ? route.fulfill({ headers: { ...headers, 'content-type': type }, body })
        : json({ name, bucket: 'x', downloadTokens: 'token', contentType: type, size: String(body.length), ...(server.checksums ? { md5Hash: createHash('md5').update(body).digest('base64') } : {}) });
    }
    if (server.denied && /:(batchGet|commit)$/.test(url.pathname)) return json({ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Denied' } }, 403);
    if (writes && url.pathname.endsWith(':batchGet')) {
      const readTime = stamp(archive.count + 1);
      return json(request.postDataJSON().documents.map(name => { const { records, id } = place(name); return records[id] ? { found: document(name), readTime } : { missing: name, readTime }; }));
    }
    if (writes && url.pathname.endsWith(':commit')) {
      if (server.refuse?.(request.postData())) return json({ error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Refused' } }, 400);
      const list = request.postDataJSON().writes || [], lose = list.length ? server.loseCommit : null;
      if (lose) server.loseCommit = null;
      if (lose === 'before') return route.abort();
      const error = commit(list);
      if (!error && list.length) server.commits.push(userOf((await request.allHeaders()).authorization));
      if (lose) return route.abort();
      return error ? json({ error }, error.code) : json({ writeResults: results(list, stamp(archive.count)), commitTime: stamp(archive.count) });
    }
    if (url.pathname.endsWith(':runAggregationQuery')) {
      const { structuredQuery, aggregations } = request.postDataJSON().structuredAggregationQuery, [, project] = decodeURIComponent(url.pathname).match(/projects\/([^/]+)/);
      const count = matching(structuredQuery, data[project]?.[structuredQuery.from[0].collectionId] || {}).length;
      return json([{ result: { aggregateFields: { [aggregations[0].alias]: { integerValue: String(count) } } }, readTime: stamp(archive.count + 1) }]);
    }
    if (url.pathname.endsWith(':runQuery')) {
      const { structuredQuery } = request.postDataJSON(), [, database] = decodeURIComponent(url.pathname).match(/(projects\/.+)\/documents:/), collection = structuredQuery.from[0].collectionId;
      if (server.deniedLists.includes(collection)) return json([{ error: { code: 403, status: 'PERMISSION_DENIED', message: 'Denied' } }], 403);
      const ids = matching(structuredQuery, data[database.split('/')[1]]?.[collection] || {}), readTime = stamp(archive.count + 1);
      if (server.listed?.(collection, ids)) return route.abort();
      return json(ids.length ? ids.map(id => ({ document: document(`${database}/documents/${collection}/${id}`), readTime })) : [{ readTime }]);
    }
    if (request.postData()) server.sent.push(`${decodeURIComponent(url.search)} ${decodeURIComponent(request.postData().replaceAll('+', ' '))}`);
    const writing = writes && url.pathname.includes('/Write/');
    if (!writing && !url.pathname.includes('/Listen/')) return route.abort();
    const sid = url.searchParams.get('SID');
    const answer = body => route.fulfill({ headers: { ...headers, 'content-type': 'text/plain' }, body });
    if (request.method() === 'POST') {
      const id = sid || `s${channels.size + 1}`;
      const channel = channels.get(id) || { queue: [], wake: () => {}, next: 1 };
      channels.set(id, channel);
      for (const [key, value] of new URLSearchParams(request.postData() || '')) {
        const message = key.endsWith('___data__') ? JSON.parse(value) : {};
        let put = change => channel.queue.push([channel.next++, [change]]);
        if (writing && (message.database || message.writes)) {
          const error = message.writes && (server.denied ? { code: 403, status: 'PERMISSION_DENIED', message: 'Denied' } : server.refuse?.(JSON.stringify(message.writes)) ? { code: 400, status: 'INVALID_ARGUMENT', message: 'Refused' } : commit(message.writes));
          const commitTime = stamp(archive.count);
          put(error ? { error } : { streamId: '1', streamToken: 'AA==', ...(message.writes ? { writeResults: results(message.writes, commitTime), commitTime } : {}) });
          channel.wake();
          continue;
        }
        const { addTarget, database } = message;
        if (!addTarget?.targetId) continue;
        const target = addTarget.targetId;
        const records = data[database.split('/')[1]] || {};
        const collection = addTarget.query?.structuredQuery.from[0].collectionId;
        const single = addTarget.documents?.documents[0].split('/').at(-2);
        if (server.cutRecords.includes(single)) { put({ targetChange: { targetChangeType: 'REMOVE', targetIds: [target], cause: { code: 14, message: 'Cut' } } }); channel.wake(); continue; }
        if (server.deniedLists.includes(collection) || server.deniedRecords.includes(single)) { put({ targetChange: { targetChangeType: 'REMOVE', targetIds: [target], cause: { code: 7, message: 'Denied' } } }); channel.wake(); continue; }
        const asked = addTarget.query?.structuredQuery;
        const ids = collection && matching(asked, records[collection] || {});
        if (ids && server.listed?.(collection, ids)) { put({ targetChange: { targetChangeType: 'REMOVE', targetIds: [target], cause: { code: 14, message: 'Cut' } } }); channel.wake(); continue; }
        const names = collection ? ids.map(id => `${database}/documents/${collection}/${id}`) : addTarget.documents.documents;
        // The client ignores what is not newer than "it was not there", so a record made later has to be.
        // A client that asks again keeps what it had, unless it hears that it is gone.
        if (collection) names.push(...[...archive.deleted].filter(name => name.startsWith(`${database}/documents/${collection}/`) && !records[collection]?.[name.split('/').at(-1)]));
        const readTime = stamp(names.some(name => { const { records, id } = place(name); return !records[id]; }) ? ++archive.count : archive.count + 1);
        const wait = single && server.late?.(single);
        if (wait) {
          const held = [], send = put;
          put = change => held.push(structuredClone(change));
          void wait.then(() => { const now = stamp(archive.count + 1); held.forEach(({ targetChange, ...rest }) => send(targetChange ? { targetChange: { ...targetChange, ...(targetChange.readTime ? { readTime: now } : {}) } } : rest)); channel.wake(); }); // the client ignores times that go back
        }
        put({ targetChange: { targetChangeType: 'ADD', targetIds: [target] } });
        for (const name of names) {
          addMember(name);
          const [from, id] = name.split('/').slice(-2);
          put(records[from]?.[id] ? { documentChange: { document: document(name), targetIds: [target] } }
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
    // Kept until the client says that it has them: it can drop a request and ask again.
    const received = Number(url.searchParams.get('AID'));
    channel.queue = channel.queue.filter(([number]) => number > received);
    if (!channel.queue.length) await new Promise(resolve => { channel.wake = resolve; });
    return answer(chunk(channel.queue)).catch(() => {});
  });
  return server;
};
