/**
 * An Android phone's own WebView can be years behind (Chrome 100-115 on a phone
 * that never updates it). There AbortSignal.any does not exist, and a screen
 * that makes its read with it stops at "This screen hit a snag". These two are
 * the browser's own functions, only where it has none.
 */

/** Run before the app starts (layout.tsx), beside crypto.randomUUID's. */
export function oldWebViewScript(): string {
  return `try{(function(A,C){if(!A||!C)return;
if(typeof A.timeout!=="function")A.timeout=function(ms){var c=new C();setTimeout(function(){c.abort(new DOMException("signal timed out","TimeoutError"));},ms);return c.signal;};
if(typeof A.any!=="function")A.any=function(list){var c=new C(),all=Array.from(list);
function end(){for(var i=0;i<all.length;i++)all[i].removeEventListener("abort",stop);}
function stop(e){end();c.abort(e.target.reason);}
for(var i=0;i<all.length;i++)if(all[i].aborted){c.abort(all[i].reason);return c.signal;}
for(i=0;i<all.length;i++)all[i].addEventListener("abort",stop);
return c.signal;};
})(self.AbortSignal,self.AbortController);}catch(e){}`;
}
