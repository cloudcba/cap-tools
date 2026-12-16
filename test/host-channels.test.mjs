import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {desktopConnectors} from '../app/desktop-connectors.mjs';

test('trusted desktop IPC endpoints appear exactly once in both the preload and host registration',async()=>{
  const [main,preload]=await Promise.all(['../app/main.mjs','../app/host-preload.cjs'].map(path=>readFile(new URL(path,import.meta.url),'utf8')));
  const exposed=preload.match(/^const names=\[(.*?)\];/m);
  assert.ok(exposed,'the preload allowlist must be explicit');
  const endpoints=[...exposed[1].matchAll(/'([^']+)'/g)].map(row=>row[1]);
  assert.match(main,/connectorExtensions\.bind\(host\)/);
  const connectors=desktopConnectors({github:{},feishu:{},insight:{}});
  const handlers=[...main.matchAll(/\bhost\('([^']+)'/g)].map(row=>row[1]).concat(connectors.endpoints());
  assert.equal(new Set(endpoints).size,endpoints.length,'duplicate preload endpoints');
  assert.equal(new Set(handlers).size,handlers.length,'duplicate desktop IPC handlers');
  assert.deepEqual(endpoints.sort(),handlers.sort());
});
