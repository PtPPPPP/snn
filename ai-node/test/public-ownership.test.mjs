import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PublicAgentOwnershipStore, hashOwnerToken, equalHashes } from "../src/agent/bff.mjs";
import { generateOwnerToken, parseCookies, buildOwnerCookie, getOwnerTokenFromRequest } from "../src/agent/bff.mjs";

test("ownership store hashes and verifies with timing-safe compare", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ownership-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new PublicAgentOwnershipStore(root);
  const token = generateOwnerToken();
  const hash = hashOwnerToken(token);
  const sessionId = "snn-agent-11111111-1111-4111-8111-111111111111";
  await store.create(sessionId, hash);
  const rec = await store.get(sessionId);
  assert.equal(rec.sessionId, sessionId);
  assert.equal(rec.ownerTokenHash, hash);
  assert.equal(equalHashes(hash, hashOwnerToken(token)), true);
  // verify succeeds
  await store.verify(sessionId, token);
  // wrong token fails closed as 404
  await assert.rejects(() => store.verify(sessionId, generateOwnerToken()), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
  // tampered token: flip the last hex digit to a guaranteed-different value so the
  // tampered token can never coincidentally equal the original when it already ends
  // in "0" (a ~1/16 flake that made verify legitimately succeed and this rejects fail)
  const tamperedTail = token.endsWith("0") ? "1" : "0";
  await assert.rejects(() => store.verify(sessionId, token.slice(0, -1) + tamperedTail), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
  // no token
  await assert.rejects(() => store.verify(sessionId, ""), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
  // unknown session
  await assert.rejects(() => store.verify("snn-agent-99999999-9999-4999-8999-999999999999", token), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
});

test("ownership store corruption fails closed and does not allow claim", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ownership-corrupt-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new PublicAgentOwnershipStore(root);
  const token = generateOwnerToken();
  const hash = hashOwnerToken(token);
  const sid = "snn-agent-22222222-2222-4222-8222-222222222222";
  await store.create(sid, hash);
  // corrupt file
  await writeFile(join(root, `${sid}.json`), "{invalid-json");
  await assert.rejects(() => store.get(sid), (e) => e.code === "AGENT_OWNERSHIP_CORRUPT");
  await assert.rejects(() => store.verify(sid, token), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
  // unknown session cannot be claimed by creating with same token? It should succeed to create new session but not claim existing corrupted one
  const sid2 = "snn-agent-33333333-3333-4333-8333-333333333333";
  await store.create(sid2, hash);
  await store.verify(sid2, token);
});

test("ownership store counts and sweeps with TTL without leaking raw tokens", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ownership-ttl-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const store = new PublicAgentOwnershipStore(root);
  const tokenA = generateOwnerToken();
  const hashA = hashOwnerToken(tokenA);
  const tokenB = generateOwnerToken();
  const hashB = hashOwnerToken(tokenB);
  const s1 = "snn-agent-aaaa0000-0000-4000-8000-000000000001";
  const s2 = "snn-agent-aaaa0000-0000-4000-8000-000000000002";
  const s3 = "snn-agent-aaaa0000-0000-4000-8000-000000000003";
  await store.create(s1, hashA);
  await store.create(s2, hashA);
  await store.create(s3, hashB);
  assert.equal(await store.countAll(), 3);
  assert.equal(await store.countByOwner(hashA), 2);
  assert.equal(await store.countByOwner(hashB), 1);
  // touch updates lastAccessAt
  const before = (await store.get(s1)).lastAccessAt;
  await new Promise((r) => setTimeout(r, 10));
  await store.touch(s1);
  const after = (await store.get(s1)).lastAccessAt;
  assert.notEqual(before, after);
  // sweep expired: make s2 expired by manipulating file directly to old date
  const oldDate = new Date(Date.now() - 100_000).toISOString();
  const rec2 = await store.get(s2);
  await writeFile(join(root, `${s2}.json`), JSON.stringify({ ...rec2, lastAccessAt: oldDate }));
  const expired = await store.sweepExpired(Date.now(), 50_000);
  assert.ok(expired.includes(s2));
  assert.ok(!expired.includes(s1));
  // never store raw token
  const raw = await store.get(s1).then((r) => JSON.stringify(r));
  assert.doesNotMatch(raw, new RegExp(tokenA.slice(0, 10)));
  // delete updates in-memory index immediately
  await store.delete(s2);
  assert.equal(await store.countAll(), 2);
  assert.equal(await store.countByOwner(hashA), 1);
  // a fresh store instance seeds its cache from disk
  const reloadedStore = new PublicAgentOwnershipStore(root);
  assert.equal(await reloadedStore.countAll(), 2);
  assert.equal(await reloadedStore.countByOwner(hashA), 1);
  assert.equal(await reloadedStore.countByOwner(hashB), 1);
});

test("cookie utilities generate and parse with expected flags", () => {
  const token = generateOwnerToken();
  assert.match(token, /^[a-f0-9]{64}$/);
  const cookie = buildOwnerCookie(token, { secure: false, path: "/api/agent", maxAgeSeconds: 86400 });
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.match(cookie, /Path=\/api\/agent/);
  assert.doesNotMatch(cookie, /Secure/);
  assert.doesNotMatch(cookie, /Domain=/);
  const secureCookie = buildOwnerCookie(token, { secure: true });
  assert.match(secureCookie, /Secure/);
  assert.match(secureCookie, /Path=\//);
  assert.match(secureCookie, /__Host-/);
  // parse
  const req = { headers: { cookie: `${cookie.split(";")[0]}; other=foo` } };
  const parsed = getOwnerTokenFromRequest(req);
  assert.equal(parsed, token);
  // missing
  assert.equal(getOwnerTokenFromRequest({ headers: {} }), undefined);
  // tampered
  const badReq = { headers: { cookie: `snn_agent_owner=bad` } };
  assert.equal(getOwnerTokenFromRequest(badReq), undefined);
  // parseCookies
  const map = parseCookies("a=1; b=2; c=\"hello\"");
  assert.equal(map.get("a"), "1");
  assert.equal(map.get("c"), "hello");
});

test("sweepExpired preserves active sessions on transient read errors and corrupt records and recovers after unlock", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ownership-transient-"));
  t.after(() => rm(root, { recursive: true, force: true }));

  const sBusy = "snn-agent-bbbb0000-0000-4000-8000-000000000001";
  const sCorrupt = "snn-agent-bbbb0000-0000-4000-8000-000000000002";
  const sExpired = "snn-agent-bbbb0000-0000-4000-8000-000000000003";
  let locked = false;
  const { readFile: fsReadFile } = await import("node:fs/promises");

  const issuesSeen = [];
  const store = new PublicAgentOwnershipStore(root, {
    io: {
      readFile: async (path, encoding) => {
        if (locked && String(path).endsWith(`${sBusy}.json`)) {
          throw Object.assign(new Error("resource busy or locked"), { code: "EBUSY" });
        }
        return fsReadFile(path, encoding);
      },
    },
    onDiagnostic: (issue) => issuesSeen.push(issue),
  });

  const tokenBusy = generateOwnerToken();
  const tokenExp = generateOwnerToken();
  await store.create(sBusy, hashOwnerToken(tokenBusy));
  await store.create(sCorrupt, hashOwnerToken(generateOwnerToken()));
  await store.create(sExpired, hashOwnerToken(tokenExp));

  // Make sCorrupt unreadable JSON and sExpired genuinely expired beyond 24h TTL
  await writeFile(join(root, `${sCorrupt}.json`), "{corrupted-json");
  const ttlMs = 24 * 60 * 60 * 1000;
  const oldIso = new Date(Date.now() - ttlMs - 60_000).toISOString();
  const recExp = await store.get(sExpired);
  await writeFile(join(root, `${sExpired}.json`), JSON.stringify({ ...recExp, lastAccessAt: oldIso }));

  // 1. Trigger sweep while sBusy temporarily returns EBUSY
  locked = true;
  const expiredFirst = await store.sweepExpired(Date.now(), ttlMs);
  assert.deepEqual(expiredFirst, [sExpired]);
  assert.equal(expiredFirst.includes(sBusy), false, "transient EBUSY must not trigger expiry");
  assert.equal(expiredFirst.includes(sCorrupt), false, "corrupt JSON must not be deleted silently");

  // Diagnostics recorded for both without deleting files on disk
  const issues = store.listIssues();
  assert.equal(issues.find((i) => i.sessionId === sBusy)?.kind, "transient_read_error");
  assert.equal(issues.find((i) => i.sessionId === sBusy)?.code, "EBUSY");
  assert.equal(issues.find((i) => i.sessionId === sCorrupt)?.kind, "corrupt_record");
  assert.ok(issuesSeen.length >= 2);
  await assert.doesNotReject(() => fsReadFile(join(root, `${sBusy}.json`), "utf8"));
  await assert.doesNotReject(() => fsReadFile(join(root, `${sCorrupt}.json`), "utf8"));
  // Corrupt record still fails closed on verify
  await assert.rejects(() => store.verify(sCorrupt, tokenBusy), (e) => e.code === "AGENT_SESSION_NOT_FOUND");

  // 2. Unlock sBusy and verify a reloaded store + subsequent sweep recover it cleanly
  locked = false;
  const expiredSecond = await store.sweepExpired(Date.now(), ttlMs);
  assert.equal(expiredSecond.includes(sBusy), false);
  await store.verify(sBusy, tokenBusy);
  assert.equal(store.listIssues().some((i) => i.sessionId === sBusy), false);
});

test("sweepExpired coordinates with concurrent renewal and does not overwrite newer cache entries", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "snn-ownership-race-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const { readFile: fsReadFile, writeFile: fsWriteFile } = await import("node:fs/promises");

  const ttlMs = 24 * 60 * 60 * 1000;
  let clockMs = Date.UTC(2026, 11, 17, 12, 0, 0);

  // Scenario A: stale-read session is renewed while sweep is paused before confirmation
  const sRenewed = "snn-agent-cccc0000-0000-4000-8000-000000000001";
  const sActiveStaleCache = "snn-agent-cccc0000-0000-4000-8000-000000000002";
  const tokenRenewed = generateOwnerToken();
  const tokenActive = generateOwnerToken();

  let pauseSweepFirstRead = false;
  let releaseSweepRead;
  let signalSweepReadPaused;
  const sweepReadPaused = new Promise((resolve) => { signalSweepReadPaused = resolve; });
  const allowSweepContinue = new Promise((resolve) => { releaseSweepRead = resolve; });

  const store = new PublicAgentOwnershipStore(root, {
    now: () => clockMs,
    io: {
      readFile: async (targetPath, encoding) => {
        const text = await fsReadFile(targetPath, encoding);
        if (pauseSweepFirstRead && String(targetPath).endsWith(`${sRenewed}.json`)) {
          pauseSweepFirstRead = false;
          signalSweepReadPaused();
          await allowSweepContinue;
        }
        return text;
      },
      writeFile: fsWriteFile,
    },
  });

  await store.create(sRenewed, hashOwnerToken(tokenRenewed));
  await store.create(sActiveStaleCache, hashOwnerToken(tokenActive));

  // Make sRenewed > 24h old and sActiveStaleCache 1h old
  const recRenewed = await store.get(sRenewed);
  await fsWriteFile(join(root, `${sRenewed}.json`), JSON.stringify({ ...recRenewed, lastAccessAt: new Date(clockMs - ttlMs - 5_000).toISOString() }));
  const recActive = await store.get(sActiveStaleCache);
  await fsWriteFile(join(root, `${sActiveStaleCache}.json`), JSON.stringify({ ...recActive, lastAccessAt: new Date(clockMs - 3_600_000).toISOString() }));

  // Start sweep; it reads old >24h snapshot for sRenewed and pauses before re-confirming
  pauseSweepFirstRead = true;
  const sweepPromise = store.sweepExpired(clockMs, ttlMs, { claim: true });
  await sweepReadPaused;

  // Concurrent verification + touch renews sRenewed and touches sActiveStaleCache with newer timestamp
  clockMs += 1_000;
  await store.verify(sRenewed, tokenRenewed, { touch: true });
  await store.touch(sActiveStaleCache);
  const renewedAfterTouch = await store.get(sRenewed);
  const activeAfterTouch = await store.get(sActiveStaleCache);

  releaseSweepRead();
  const expired = await sweepPromise;
  assert.deepEqual(expired, []);

  // Both sessions remain on disk, in cache with the newer timestamp, and verifiable
  await store.verify(sRenewed, tokenRenewed);
  const listAfter = await store.listByOwner(hashOwnerToken(tokenActive));
  assert.equal(listAfter[0].lastAccessAt, activeAfterTouch.lastAccessAt);
  assert.equal((await store.get(sRenewed)).lastAccessAt, renewedAfterTouch.lastAccessAt);

  // Scenario B: sweep claims expired session first; concurrent verify/touch must fail closed and not resurrect it
  const sClaimed = "snn-agent-cccc0000-0000-4000-8000-000000000003";
  const tokenClaimed = generateOwnerToken();
  await store.create(sClaimed, hashOwnerToken(tokenClaimed));
  const recClaimed = await store.get(sClaimed);
  await fsWriteFile(join(root, `${sClaimed}.json`), JSON.stringify({ ...recClaimed, lastAccessAt: new Date(clockMs - ttlMs - 5_000).toISOString() }));

  const claimedExpired = await store.sweepExpired(clockMs, ttlMs, { claim: true });
  assert.deepEqual(claimedExpired, [sClaimed]);
  await assert.rejects(() => store.verify(sClaimed, tokenClaimed, { touch: true }), (e) => e.code === "AGENT_SESSION_NOT_FOUND");
  await store.touch(sClaimed);
  await assert.rejects(() => fsReadFile(join(root, `${sClaimed}.json`), "utf8"), (e) => e.code === "ENOENT");
});
