// Hosted fictional fixtures only. Real providers and staging are not contacted.
import assert from 'node:assert/strict';
import {mkdir, readFile, writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {spawn} from 'node:child_process';
import {chromium} from 'playwright';
import {allowedRequest, routeFixtureRequest} from './sales_xray_visual.mjs';
import {textZoom} from './wb_matrix_lib.mjs';
assert.equal(process.env.CI, 'true', 'Hosted execution only');
const [output, requestPath] = process.argv.slice(2);
const request = JSON.parse(await readFile(requestPath, 'utf8'));
await mkdir(output, {recursive: true});
const origin='http://127.0.0.1:18216';
const admin='/review-fixture/ai-providers?tab=routing';
const mentor='/review-fixture/ask-dipak?mentor=lesson&ai=1';
const receipt={source_sha: request.source_sha, scope:'Release2 fictional browser journeys; no paid provider or staging proof', status:'running', actions:[], frames:[], fontProbes:[], console:[], failed:[], blocked:[], uncaught:[]};
const env=Object.fromEntries(['PATH','HOME','TMPDIR','PLAYWRIGHT_BROWSERS_PATH'].filter(k=>process.env[k]).map(k=>[k,process.env[k]]));
let server,browser;
const stop=async()=>{if(!server)return;try{process.kill(-server.pid,'SIGTERM');}catch{} await new Promise(r=>setTimeout(r,1500));server=null;};
const deadline=setTimeout(()=>{if(server)try{process.kill(-server.pid,'SIGTERM');}catch{}process.exit(1);},480000);
async function start(app, route){
 server=spawn(process.execPath,[resolve(`${app}/node_modules/next/dist/bin/next`),'dev','--turbopack','--hostname','127.0.0.1','--port','18216'],{cwd:resolve(app),detached:true,stdio:'ignore',env:{...env,AC_ADMIN_LOCAL_PREVIEW:'1',AC_SALES_XRAY_REVIEW:'1',NEXT_TELEMETRY_DISABLED:'1'}});
 for(let i=0;i<100&&server.exitCode===null;i++){
  try{if((await fetch(origin+route,{signal:AbortSignal.timeout(12000)})).status===200)return;}catch{}
  await new Promise(r=>setTimeout(r,250));
 }
 throw new Error('Fixture server failed');
}
async function contextFor(routes, mock){
 const context=await browser.newContext({viewport:{width:390,height:844},hasTouch:true,isMobile:true,reducedMotion:'reduce',serviceWorkers:'block',acceptDownloads:false});
 await context.route('**/*',async route=>{
  const req=route.request(),url=new URL(req.url());
  if(await mock?.(route,req,url))return;
  if(url.origin===origin&&req.method()==='GET'&&url.pathname==='/v1/app/config'){
   receipt.mockedAppConfig=(receipt.mockedAppConfig??0)+1;
   return route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({min_app_version:{android:'0.0.0',ios:'0.0.0',desktop:'0.0.0'},recommended_app_version:{android:'0.0.0',ios:'0.0.0',desktop:'0.0.0'},features_off:[]})});
  }
  if(url.origin===origin&&req.method()==='GET'&&url.pathname==='/__nextjs_font/geist-latin.woff2'&&!url.search)return route.continue();
  if(url.origin===origin&&url.pathname==='/health')return routeFixtureRequest(route,origin,routes);
  if(!allowedRequest(req,origin,routes))receipt.blocked.push({method:req.method(),path:url.pathname,origin:url.origin});
  return routeFixtureRequest(route,origin,routes);
 });
 const page=await context.newPage(); page.setDefaultTimeout(15000);
 page.on('console',m=>{if(m.type()==='error')receipt.console.push(m.text().slice(0,500));});
 page.on('pageerror',e=>receipt.uncaught.push(String(e).slice(0,500)));
 page.on('requestfailed',req=>receipt.failed.push({path:new URL(req.url()).pathname,type:req.resourceType(),error:req.failure()?.errorText}));
 return {context,page};
}
async function frame(page,name,width=390,height=844,theme='light',fontScale=1){
 await page.setViewportSize({width,height});
 await page.evaluate(theme=>document.documentElement.setAttribute('data-theme',theme),theme);
 await page.evaluate(async()=>{await document.fonts.ready;if(document.activeElement instanceof HTMLElement)document.activeElement.blur();});
 if(fontScale!==1)await page.evaluate(textZoom,fontScale);
 await page.waitForTimeout(200);
 const overflow=await page.evaluate(()=>Math.max(0,document.documentElement.scrollWidth-innerWidth));
 assert.equal(overflow,0,name+' overflow');
 await page.screenshot({path:resolve(output,name+'.png'),fullPage:true});
 receipt.frames.push({name:name+'.png',width,height,theme,fontScale,overflow});
}
try{
 browser=await chromium.launch();
 await start('apps/admin-web',admin);
 const revisions={};
 const {context,page}=await contextFor(new Set([admin]),async(route,req,url)=>{
  const action=url.pathname.match(/^\/v1\/admin\/providers\/control\/(route|feature_test)$/)?.[1];
  if(url.origin!==origin||req.method()!=='POST'||!action)return false;
  const body=req.postDataJSON();
  assert.ok(['call_data.fast','ask_dipak'].includes(body.feature));
  assert.equal(body.expected_revision,revisions[body.feature]??0);
  assert.ok(!JSON.stringify(body).includes('key'));
  if(action==='route')revisions[body.feature]=(revisions[body.feature]??0)+1;
  receipt.actions.push({action,...body});
  await new Promise(r=>setTimeout(r,250));
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:true,revision:revisions[body.feature],model:'example-long-context-model',input_tokens:12,output_tokens:5})});return true;
 });
 await page.goto(origin+admin,{waitUntil:'networkidle'});
 assert.equal(await page.locator('select').count(),2);
 for(const [w,h,t] of [[390,844,'light'],[390,844,'dark'],[360,780,'light'],[1440,900,'light']])await frame(page,`routing-default-${w}-${t}`,w,h,t);
 await page.setViewportSize({width:390,height:844});
 for(const name of ['Call analysis','Ask Dipak']){
  const section=page.locator('section').filter({has:page.getByRole('heading',{name,exact:true})}).last();
  const provider=page.getByLabel(`Provider for ${name}`,{exact:true});
  const save=section.getByRole('button',{name:'Save route',exact:true});
  const test=section.getByRole('button',{name:'Test this feature',exact:true});
  assert.ok(await save.isDisabled());assert.ok(await test.isDisabled());
  await provider.selectOption('fictional-connection');
  await page.getByLabel(`Model for ${name}`,{exact:true}).selectOption('example-long-context-model');
  assert.ok(await test.isDisabled());await save.click();
  await page.getByText('Route saved. New requests use this provider and model.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Dismiss notice',exact:true}).click();
  assert.ok(await test.isEnabled());await test.click();
  await page.getByText('Feature test passed with synthetic data using the saved provider and model.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Dismiss notice',exact:true}).click();
  await frame(page,`routing-selected-${name.replaceAll(' ','-')}`);
  await provider.selectOption('');await save.click();
  await page.getByText('Default restored. New requests use the current feature defaults.',{exact:true}).waitFor();
  await page.getByRole('button',{name:'Dismiss notice',exact:true}).click();
  assert.ok(await test.isDisabled());
 }
 await page.setViewportSize({width:360,height:780});
 const field=page.getByLabel('Provider for Call analysis',{exact:true});
 const before=await field.evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
 await frame(page,'routing-360-130',360,780,'dark',1.3);
 const after=await field.evaluate(e=>parseFloat(getComputedStyle(e).fontSize));
 assert.ok(Math.abs(after/before-1.3)<0.02);receipt.fontProbes.push({surface:'routing',before,after});
 await context.close();await stop();
 await start('apps/sales-xray-web',mentor);
 const learner=await contextFor(new Set([mentor]));
 await learner.page.goto(origin+mentor,{waitUntil:'networkidle'});
 await learner.page.getByRole('button',{name:'Use AI drafts',exact:true}).waitFor();
 for(const [w,h,t] of [[390,844,'light'],[390,844,'dark'],[360,780,'light'],[1440,900,'light']])await frame(learner.page,`mentor-optional-${w}-${t}`,w,h,t);
 await learner.page.getByRole('button',{name:'Use AI drafts',exact:true}).click();
 await learner.page.locator('textarea').fill('How can I practise this approved lesson?');
 await learner.page.locator('form button[type="submit"]').click();
 await learner.page.getByLabel('AI draft',{exact:true}).waitFor();
 assert.ok((await learner.page.getByLabel('AI draft',{exact:true}).innerText()).includes('Not reviewed by Dipak'));
 await frame(learner.page,'mentor-ai-draft',390,844,'light');
 await frame(learner.page,'mentor-ai-draft-360-130',360,780,'dark',1.3);
 const draftLabel=await learner.page.getByText('AI draft · Not reviewed by Dipak',{exact:true}).boundingBox();
 const composer=await learner.page.locator('form').boundingBox();
 assert.ok(draftLabel&&composer&&draftLabel.y>=0&&draftLabel.y+draftLabel.height<=composer.y,'Draft label must be visible above composer at 130%');
 receipt.draftVisibleAt130=true;
 await learner.page.getByLabel('AI draft',{exact:true}).evaluate(el=>{const panel=el.parentElement;panel.scrollTop=panel.scrollHeight;});
 const newQuestion=await learner.page.getByRole('button',{name:'New question',exact:true}).boundingBox();
 assert.ok(newQuestion&&composer&&newQuestion.y>=0&&newQuestion.y+newQuestion.height<=composer.y,'Draft end must remain reachable inside the conversation');
 receipt.draftEndReachableAt130=true;
 await learner.page.getByRole('button',{name:'Use approved lessons',exact:true}).click();
 assert.equal(await learner.page.getByLabel('AI draft',{exact:true}).count(),0);
 const approved=await learner.page.getByText('Ask Dipak · Approved stored lesson',{exact:true}).boundingBox();
 assert.ok(approved&&composer&&approved.y>=0&&approved.y+approved.height<=composer.y,'Approved lesson source must be visible after leaving AI mode');
 receipt.approvedSourceVisibleAfterOptOut=true;
 await learner.context.close();
 receipt.expectedAbortedRefreshes=receipt.failed.filter(r=>r.path==='/review-fixture/ai-providers'&&r.type==='fetch'&&r.error==='net::ERR_ABORTED');
 // The compatibility provider deliberately aborts its first read-only GET in
 // Strict Mode cleanup (and on context close); retain and classify only that
 // exact request. ERR_FAILED, console errors and blocked traffic still fail.
 receipt.expectedAbortedConfig=receipt.failed.filter(r=>r.path==='/v1/app/config'&&r.type==='fetch'&&r.error==='net::ERR_ABORTED');
 assert.ok(receipt.expectedAbortedConfig.length<=(receipt.mockedAppConfig??0));
 assert.equal(receipt.failed.length-receipt.expectedAbortedRefreshes.length-receipt.expectedAbortedConfig.length,0);
 assert.equal(receipt.console.length,0);assert.equal(receipt.blocked.length,0);assert.equal(receipt.uncaught.length,0);
 receipt.status='pass';
}catch(error){receipt.status='fail';receipt.failure=String(error).slice(0,1800);}
finally{await writeFile(resolve(output,'receipt.json'),JSON.stringify(receipt,null,2));await browser?.close();await stop();clearTimeout(deadline);}
process.exit(receipt.status==='pass'?0:1);
