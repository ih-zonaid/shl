package io.foxbiz.shellular.lab;

/**
 * JavaScript injected into the lab browser's page.
 *
 * Two modes share one swap primitive:
 *
 *   one-shot  Java calls COLLECT, gets back the visible images, swaps them.
 *   auto      AUTO_ON installs observers that push batches to Java as images
 *             scroll in, and Java answers with __labSwap calls.
 *
 * Nothing here reads pixels, so no canvas tainting and no CORS — Java hands
 * the *URL* to the PC and the PC fetches the image itself.
 */
final class LabScript {

    private LabScript() {}

    /** Shorter side, in CSS px, below which an image is not worth swapping. */
    private static final int MIN_SIZE = 96;

    /** Cap per one-shot tap — the PC swaps serially at ~85ms each. */
    private static final int MAX_IMAGES = 8;

    /** Images per auto-mode batch. */
    private static final int BATCH = 6;

    /** Queue ceiling; scrolling fast must not build an unbounded backlog. */
    private static final int MAX_QUEUE = 20;

    /** Coalesce bursts of observer callbacks into one request. */
    private static final int DEBOUNCE_MS = 250;

    /** Start swapping this many px before an image reaches the viewport. */
    private static final int MARGIN_PX = 300;

    /**
     * Installs window.__labSwap. Idempotent, and a prerequisite for both modes.
     *
     * data-lab-done is the loop guard: __labSwap sets it, and every code path
     * that could re-enqueue an element checks it. Without that, writing a data:
     * URI into src trips our own attribute observer and swaps forever.
     */
    private static final String SWAP_FN =
        "if(!window.__labSwap){" +
        "  window.__labSeq=0;" +
        "  window.__labSwap=function(id,uri){" +
        "    var el=document.querySelector('[data-lab-id=\"'+id+'\"]');" +
        "    if(!el)return false;" +
        // <picture><source srcset> outranks img.src, so the sources have to go
        // or the browser re-resolves straight back to the original.
        "    var p=el.parentElement;" +
        "    if(p&&p.tagName==='PICTURE'){" +
        "      var s=p.querySelectorAll('source');" +
        "      for(var i=0;i<s.length;i++)s[i].remove();" +
        "    }" +
        "    el.removeAttribute('srcset');" +
        "    el.removeAttribute('sizes');" +
        "    try{el.srcset='';}catch(e){}" +
        "    el.src=uri;" +
        "    el.setAttribute('data-lab-done','1');" +
        "    return true;" +
        "  };" +
        "}";

    /**
     * Returns a JSON array of {id, src} for visible, unswapped images.
     * evaluateJavascript serialises the returned array to JSON for us.
     */
    static final String COLLECT =
        "(function(){" +
        SWAP_FN +
        "  var out=[],imgs=document.querySelectorAll('img');" +
        "  for(var i=0;i<imgs.length&&out.length<" + MAX_IMAGES + ";i++){" +
        "    var im=imgs[i],r=im.getBoundingClientRect();" +
        "    if(r.width<" + MIN_SIZE + "||r.height<" + MIN_SIZE + ")continue;" +
        "    if(r.bottom<0||r.top>window.innerHeight)continue;" +
        "    if(im.getAttribute('data-lab-done')==='1')continue;" +
        "    var src=im.currentSrc||im.src;" +
        "    if(!src||src.lastIndexOf('data:',0)===0)continue;" +
        "    var id=im.getAttribute('data-lab-id');" +
        "    if(!id){id='lab'+(window.__labSeq++);im.setAttribute('data-lab-id',id);}" +
        "    out.push({id:id,src:src});" +
        "  }" +
        "  return out;" +
        "})()";

    /**
     * Installs auto mode. Idempotent — re-running it just rescans, which is
     * what makes the keep-alive loop safe after a page navigation.
     */
    static final String AUTO_ON =
        "(function(){" +
        SWAP_FN +
        "  if(window.__labAuto){window.__labAuto.rescan();return true;}" +
        "  var queue=[],inFlight=false,timer=null;" +
        "  function srcOf(el){return el.currentSrc||el.src||'';}" +
        "  function eligible(el){" +
        "    if(!el.isConnected)return false;" +
        "    if(el.getAttribute('data-lab-done')==='1')return false;" +
        "    var s=srcOf(el);" +
        "    if(!s||s.lastIndexOf('data:',0)===0)return false;" +
        "    var r=el.getBoundingClientRect();" +
        "    return r.width>=" + MIN_SIZE + "&&r.height>=" + MIN_SIZE + ";" +
        "  }" +
        "  function visible(el){" +
        "    var r=el.getBoundingClientRect();" +
        "    return r.bottom>-" + MARGIN_PX + "&&r.top<window.innerHeight+" + MARGIN_PX + ";" +
        "  }" +
        "  function enqueue(el){" +
        "    if(!eligible(el))return;" +
        "    if(queue.indexOf(el)>=0)return;" +
        "    queue.push(el);" +
        // Backpressure: the oldest entries have scrolled away by now.
        "    while(queue.length>" + MAX_QUEUE + ")queue.shift();" +
        "    schedule();" +
        "  }" +
        "  function schedule(){" +
        "    if(timer||inFlight)return;" +
        "    timer=setTimeout(function(){timer=null;drain();}," + DEBOUNCE_MS + ");" +
        "  }" +
        "  function drain(){" +
        "    if(inFlight||!queue.length)return;" +
        "    var items=[];" +
        "    while(queue.length&&items.length<" + BATCH + "){" +
        "      var el=queue.shift();" +
        "      if(!eligible(el)||!visible(el))continue;" +
        "      var id=el.getAttribute('data-lab-id');" +
        "      if(!id){id='lab'+(window.__labSeq++);el.setAttribute('data-lab-id',id);}" +
        "      items.push({id:id,src:srcOf(el)});" +
        "    }" +
        "    if(!items.length)return;" +
        "    inFlight=true;" +
        "    try{window.__labBridge.requestSwap(JSON.stringify(items));}" +
        "    catch(e){inFlight=false;}" +
        "  }" +
        // Java calls this when a batch finishes, freeing the next one.
        "  window.__labAutoDone=function(){" +
        "    inFlight=false;" +
        "    if(queue.length)schedule();" +
        "  };" +
        "  var io=new IntersectionObserver(function(es){" +
        "    for(var i=0;i<es.length;i++)if(es[i].isIntersecting)enqueue(es[i].target);" +
        "  },{rootMargin:'" + MARGIN_PX + "px'});" +
        "  function watch(el){" +
        "    if(el.__labWatched)return;" +
        "    el.__labWatched=true;" +
        "    io.observe(el);" +
        "  }" +
        "  function scan(root){" +
        "    if(!root||!root.querySelectorAll)return;" +
        "    if(root.tagName==='IMG'){watch(root);return;}" +
        "    var imgs=root.querySelectorAll('img');" +
        "    for(var i=0;i<imgs.length;i++)watch(imgs[i]);" +
        "  }" +
        "  var mo=new MutationObserver(function(muts){" +
        "    for(var i=0;i<muts.length;i++){" +
        "      var m=muts[i];" +
        "      if(m.type==='attributes'){" +
        "        var t=m.target;" +
        "        if(!t||t.tagName!=='IMG')continue;" +
        "        var s=srcOf(t);" +
        // Our own write — ignoring it is what stops the infinite loop.
        "        if(!s||s.lastIndexOf('data:',0)===0)continue;" +
        // A real src change means this element is recycled: swap it again.
        "        t.removeAttribute('data-lab-done');" +
        "        watch(t);" +
        "        if(visible(t))enqueue(t);" +
        "      }else{" +
        "        for(var j=0;j<m.addedNodes.length;j++){" +
        "          var n=m.addedNodes[j];" +
        "          if(n.nodeType===1)scan(n);" +
        "        }" +
        "      }" +
        "    }" +
        "  });" +
        "  mo.observe(document.documentElement,{childList:true,subtree:true," +
        "    attributes:true,attributeFilter:['src','srcset']});" +
        "  window.__labAuto={" +
        "    rescan:function(){scan(document);}," +
        "    stop:function(){" +
        "      try{io.disconnect();}catch(e){}" +
        "      try{mo.disconnect();}catch(e){}" +
        "      queue=[];inFlight=false;" +
        "      if(timer){clearTimeout(timer);timer=null;}" +
        "      window.__labAuto=null;" +
        "    }" +
        "  };" +
        "  scan(document);" +
        "  return true;" +
        "})()";

    /** Tears auto mode down. Safe to call when it was never installed. */
    static final String AUTO_OFF =
        "(function(){" +
        "  if(window.__labAuto)window.__labAuto.stop();" +
        "  return true;" +
        "})()";

    /** Longest side of a captured video frame; faces swap fine well below this. */
    private static final int FRAME_MAX_PX = 1080;

    /**
     * Grabs the current frame of the largest visible <video>.
     *
     * This works at all because reels play through MSE: the page appends the
     * bytes itself and the element's src is a blob: URL it created, which is
     * same-origin, so the canvas is not tainted.  A plain cross-origin
     * <video src> would throw SecurityError here, and DRM would draw black —
     * both are reported back rather than guessed at.
     *
     * Returns {ok:true, frame, w, h} or {ok:false, err}.
     */
    static final String CAPTURE_VIDEO =
        "(function(){" +
        "  if(!window.__labVideoShow){" +
        "    window.__labVideoShow=function(uri){" +
        "      var v=window.__labVideoTarget;" +
        "      if(!v||!v.isConnected)return false;" +
        "      var r=v.getBoundingClientRect();" +
        "      var ov=document.getElementById('__labOverlay');" +
        "      if(!ov){" +
        "        ov=document.createElement('img');" +
        "        ov.id='__labOverlay';" +
        "        document.body.appendChild(ov);" +
        "      }" +
        "      ov.src=uri;" +
        // pointer-events:none so a tap still reaches the player underneath.
        "      ov.style.cssText='position:fixed;z-index:2147483647;'+" +
        "        'pointer-events:none;object-fit:contain;'+" +
        "        'left:'+r.left+'px;top:'+r.top+'px;'+" +
        "        'width:'+r.width+'px;height:'+r.height+'px';" +
        "      var kill=function(){" +
        "        var o=document.getElementById('__labOverlay');" +
        "        if(o&&o.parentNode)o.parentNode.removeChild(o);" +
        "      };" +
        // A frozen frame pinned over moving video or a scrolled-away player
        // is worse than no frame at all.
        "      v.addEventListener('play',kill,{once:true});" +
        "      window.addEventListener('scroll',kill,{once:true,passive:true});" +
        "      return true;" +
        "    };" +
        "  }" +
        "  var vs=document.querySelectorAll('video'),best=null,area=0;" +
        "  for(var i=0;i<vs.length;i++){" +
        "    var v=vs[i],r=v.getBoundingClientRect();" +
        "    if(r.width<50||r.height<50)continue;" +
        "    if(r.bottom<0||r.top>window.innerHeight)continue;" +
        "    var a=r.width*r.height;" +
        "    if(a>area){area=a;best=v;}" +
        "  }" +
        "  if(!best)return{ok:false,err:'novideo'};" +
        "  if(!best.videoWidth||!best.videoHeight)return{ok:false,err:'nometa'};" +
        "  window.__labVideoTarget=best;" +
        "  var s=Math.min(1," + FRAME_MAX_PX + "/Math.max(best.videoWidth,best.videoHeight));" +
        "  var c=document.createElement('canvas');" +
        "  c.width=Math.round(best.videoWidth*s);" +
        "  c.height=Math.round(best.videoHeight*s);" +
        "  var ctx=c.getContext('2d');" +
        "  try{ctx.drawImage(best,0,0,c.width,c.height);}" +
        "  catch(e){return{ok:false,err:'draw: '+e};}" +
        // getImageData throws the same SecurityError as toDataURL but over a
        // 32px patch, so it doubles as the taint probe and the black test.
        "  try{" +
        "    var px=ctx.getImageData(Math.max(0,(c.width>>1)-16)," +
        "      Math.max(0,(c.height>>1)-16),32,32).data;" +
        "    var lit=0;" +
        "    for(var k=0;k<px.length;k+=4){" +
        "      if(px[k]>12||px[k+1]>12||px[k+2]>12){lit++;break;}" +
        "    }" +
        "    if(!lit)return{ok:false,err:'black'};" +
        "  }catch(e){return{ok:false,err:'tainted'};}" +
        "  try{" +
        "    return{ok:true,frame:c.toDataURL('image/jpeg',0.85)," +
        "      w:c.width,h:c.height,paused:best.paused};" +
        "  }catch(e){return{ok:false,err:'tainted'};}" +
        "})()";

    /** True when a video big enough to be the page's subject is on screen. */
    static final String HAS_VIDEO =
        "(function(){" +
        "  var vs=document.querySelectorAll('video');" +
        "  for(var i=0;i<vs.length;i++){" +
        "    var r=vs[i].getBoundingClientRect();" +
        "    if(r.width<120||r.height<120)continue;" +
        "    if(r.bottom<0||r.top>window.innerHeight)continue;" +
        "    return true;" +
        "  }" +
        "  return false;" +
        "})()";

    /** Puts a swapped frame over the video it came from. */
    static String showVideo(String dataUri) {
        return "window.__labVideoShow&&window.__labVideoShow('" + escape(dataUri) + "')";
    }

    /** Clears the done flags so everything on the page can be swapped again. */
    static final String RESET =
        "(function(){" +
        "  var d=document.querySelectorAll('[data-lab-done]');" +
        "  for(var i=0;i<d.length;i++)d[i].removeAttribute('data-lab-done');" +
        "  var o=document.getElementById('__labOverlay');" +
        "  if(o&&o.parentNode)o.parentNode.removeChild(o);" +
        "  if(window.__labAuto)window.__labAuto.rescan();" +
        "  return d.length;" +
        "})()";

    /** Builds a call that puts one swapped image back in place. */
    static String apply(String id, String dataUri) {
        return "window.__labSwap&&window.__labSwap('" + escape(id) + "','"
                + escape(dataUri) + "')";
    }

    /** Lets the page's queue release the next batch. */
    static final String AUTO_DONE =
        "window.__labAutoDone&&window.__labAutoDone()";

    private static String escape(String s) {
        return s.replace("\\", "\\\\")
                .replace("'", "\\'")
                .replace("\n", "")
                .replace("\r", "");
    }
}
