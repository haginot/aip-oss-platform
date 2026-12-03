import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {browser} from './browser-helper.mjs';

test('browser startup failure closes its supplied real listening environment and retains the cause',async t=>{
 const server=http.createServer();server.listen(0,'127.0.0.1');await once(server,'listening');
 const prior=process.env.ENTERPRISE_CHROME;process.env.ENTERPRISE_CHROME='/no-such-enterprise-browser';
 t.after(()=>{if(prior===undefined)delete process.env.ENTERPRISE_CHROME;else process.env.ENTERPRISE_CHROME=prior;server.close();});
 let closed=0;
 await assert.rejects(browser({environment:{async close(){closed++;await new Promise(resolve=>server.close(resolve));}}}),e=>e.code==='ENOENT');
 assert.equal(closed,1);assert.equal(server.listening,false);
});

test('browser startup retains both the executable failure and a cleanup failure',async t=>{
 const prior=process.env.ENTERPRISE_CHROME;process.env.ENTERPRISE_CHROME='/no-such-enterprise-browser';
 t.after(()=>{if(prior===undefined)delete process.env.ENTERPRISE_CHROME;else process.env.ENTERPRISE_CHROME=prior;});
 const cleanup=new Error('environment cleanup failed');
 await assert.rejects(browser({environment:{async close(){throw cleanup;}}}),e=>e instanceof AggregateError&&e.errors[0].code==='ENOENT'&&e.errors[1]===cleanup);
});
