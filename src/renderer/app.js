'use strict';
// NovaPulse renderer. Ported from the original single-file web app (api_client_v2.html);
// browser-only plumbing (localStorage, fetch/XHR, EventSource, downloads, prompt/confirm) now goes through window.novapulse (preload).
const NP = window.novapulse;

// ==================== STATE ====================
let S={collections:[],activeId:null,environments:[{name:'Default',variables:{}}],activeEnv:0,globals:{},
    globalHeaders:[],  // [{key,value,enabled,scope:'all'|'env',envName?}]
    openTabs:[],collapsed:[],collectionOrder:[],ui:{},
    mcpConn:null,mcpSid:null,mcpCaps:null,mcpNfo:null};
let Ed={},renTgt=null,mcpMid=1;
let apiInfo=null,lastLoad={dir:'',errors:[]},stateLoaded=false,colsReady=false,mcpItems=[];
// Settings from novapulse.config.json (see Settings modal); defaults until app:info arrives.
const setting=(k,def)=>{const v=apiInfo?.settings?.[k];return v===undefined?def:v};

// ==================== CORE ====================
const $=id=>document.getElementById(id);
// Ribbon grain: a 160px noise tile generated once, laid over the window with soft-light (see body::after in styles.css).
function initGrain(){try{const c=document.createElement('canvas');c.width=c.height=160;const x=c.getContext('2d');const d=x.createImageData(160,160);for(let i=0;i<d.data.length;i+=4){const v=96+Math.floor(Math.random()*64);d.data[i]=d.data[i+1]=d.data[i+2]=v;d.data[i+3]=255}x.putImageData(d,0,0);document.documentElement.style.setProperty('--grain',`url(${c.toDataURL('image/png')})`)}catch{}}
// Tooltips: replaces the native title popup. While the pointer or keyboard focus is on an element its title is parked in data-tip (so the browser stays quiet) and restored on leave.
const TIP={el:null,cur:null,timer:null};
function tipNode(){if(!TIP.el){const e=document.createElement('div');e.id='tip';e.className='tip';e.setAttribute('role','tooltip');document.body.appendChild(e);TIP.el=e}return TIP.el}
function tipPlace(t,txt){
    const e=tipNode();e.classList.remove('show');e.textContent='';
    const m=/^(.*?)\s*\(((?:Ctrl|Alt|Shift|Cmd|F\d{1,2})[^()]*)\)$/.exec(txt),k=/^(?:Ctrl|Alt|Shift|Cmd)\+\S+$/.test(txt)?txt:m&&m[2];
    if(!k||m){const s=document.createElement('span');s.textContent=m?m[1]:txt;e.appendChild(s)}
    if(k){const b=document.createElement('kbd');b.textContent=k;e.appendChild(b)}
    e.style.left='0px';e.style.top='0px';e.style.display='flex';e.style.visibility='hidden';
    const r=t.getBoundingClientRect(),w=e.offsetWidth,h=e.offsetHeight,pad=8;
    let x=Math.max(pad,Math.min(r.left+r.width/2-w/2,innerWidth-w-pad)),y=r.bottom+pad;
    if(y+h>innerHeight-pad)y=Math.max(pad,r.top-h-pad);
    e.style.left=Math.round(x)+'px';e.style.top=Math.round(y)+'px';e.style.display='';e.style.visibility='';e.classList.add('show');
}
function tipOpen(t,delay){
    const raw=t.getAttribute('title');
    if(raw!==null){t.dataset.tip=raw;t.removeAttribute('title')}
    const txt=(t.dataset.tip||'').trim();
    if(!txt)return;
    TIP.cur=t;TIP.timer=setTimeout(()=>tipPlace(t,txt),delay);
}
function tipHide(){clearTimeout(TIP.timer);if(TIP.el)TIP.el.classList.remove('show')}
function tipLeave(){tipHide();const t=TIP.cur;TIP.cur=null;if(t&&t.dataset.tip!==undefined){if(!t.hasAttribute('title'))t.setAttribute('title',t.dataset.tip);delete t.dataset.tip}}
function initTips(){
    const find=e=>e.target.closest?e.target.closest('[title],[data-tip]'):null;
    document.addEventListener('mouseover',e=>{const t=find(e);if(t===TIP.cur&&t)return;tipLeave();if(t)tipOpen(t,380)});
    document.addEventListener('mouseout',e=>{if(!e.relatedTarget)tipLeave()});
    document.addEventListener('focusin',e=>{const t=find(e);if(t&&t!==TIP.cur&&e.target.matches(':focus-visible')){tipLeave();tipOpen(t,0)}});
    document.addEventListener('focusout',tipLeave);
    document.addEventListener('mousedown',tipHide,true);
    document.addEventListener('scroll',tipHide,true);
    document.addEventListener('keydown',e=>{if(e.key==='Escape')tipHide()},true);
}
const gid=()=>'id_'+Math.random().toString(36).substr(2,12)+Date.now().toString(36);
const esc=s=>{if(s===undefined||s===null)return'';return String(s).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&#39;')};
const fmtB=b=>{if(!b)return'0 B';const k=1024,u=['B','KB','MB','GB'],i=Math.min(u.length-1,Math.floor(Math.log(b)/Math.log(k)));return parseFloat((b/Math.pow(k,i)).toFixed(1))+' '+u[i]};
const errMsg=e=>String((e&&e.message)||e).replace(/^Error invoking remote method '[^']+': (?:\w*Error: )?/,'');
// Material Symbols icon; the glyph name lives in data-i so it never enters textContent.
const ic=(n,c='')=>`<i class="ms ${c}" data-i="${n}" aria-hidden="true"></i>`;
function synHL(j){return esc(j).replace(/("(\\u[a-zA-Z0-9]{4}|\\[^u]|[^\\"])*"(\s*:)?|\b(true|false|null)\b|-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)/g,m=>{let c='j-n';if(/^"/.test(m))c=/:$/.test(m)?'j-k':'j-s';else if(/true|false/.test(m))c='j-n';else if(/null/.test(m))c='j-z';return`<span class="${c}">${m}</span>`})}
// Small inline JSON (MCP tool results, stream entries): highlighted text, no editor instance.
function jsonPre(data){return`<pre class="json-pre mono">${synHL(JSON.stringify(data,null,2))}</pre>`}

// ==================== MONACO (JSON editors + response viewer) ====================
// Loaded through the AMD loader from vendor/. If it fails the app still works with plain textareas.
const MONACO=new Promise(res=>{
    try{require.config({paths:{vs:'vendor/monaco/vs'}});require(['vs/editor/editor.main'],()=>res(window.monaco),e=>{console.error(e);res(null)})}
    catch(e){console.error(e);res(null)}
}).then(async m=>{if(m)try{await document.fonts.load('400 13px "JetBrains Mono"')}catch{}return m});
// Monaco themes take hex, so the Ribbon tokens are resolved through a canvas pixel.
const tokHex=(()=>{let cx;return name=>{
    cx??=document.createElement('canvas').getContext('2d',{willReadFrequently:true});
    cx.clearRect(0,0,1,1);cx.fillStyle='#000';cx.fillStyle=getComputedStyle(document.documentElement).getPropertyValue(name).trim();cx.fillRect(0,0,1,1);
    const[r,g,b,a]=cx.getImageData(0,0,1,1).data,h=n=>n.toString(16).padStart(2,'0');return'#'+h(r)+h(g)+h(b)+(a<255?h(a):'');
}})();
function monacoSetup(){
    const t=tokHex,none='#00000000';
    monaco.editor.defineTheme('ribbon',{base:'vs-dark',inherit:true,
        rules:[
            {token:'',foreground:t('--color-ink').slice(1)},
            {token:'string.key.json',foreground:t('--color-cool').slice(1)},
            {token:'string.value.json',foreground:t('--color-ink-2').slice(1)},
            {token:'number.json',foreground:t('--color-ink').slice(1)},
            {token:'keyword.json',foreground:t('--color-accent').slice(1)},
            {token:'delimiter.bracket.json',foreground:t('--color-muted').slice(1)},
            {token:'delimiter.array.json',foreground:t('--color-muted').slice(1)},
            {token:'delimiter.colon.json',foreground:t('--color-muted').slice(1)},
            {token:'delimiter.comma.json',foreground:t('--color-muted').slice(1)},
            {token:'keyword.js',foreground:t('--color-cool').slice(1)},
            {token:'string.js',foreground:t('--color-ink-2').slice(1)},
            {token:'number.js',foreground:t('--color-ink').slice(1)},
            {token:'comment.js',foreground:t('--color-muted').slice(1),fontStyle:'italic'},
            {token:'regexp.js',foreground:t('--color-accent').slice(1)},
            {token:'delimiter.js',foreground:t('--color-muted').slice(1)},
            {token:'delimiter.bracket.js',foreground:t('--color-muted').slice(1)}
        ],
        colors:{
            'editor.background':t('--color-paper-3'),'editor.foreground':t('--color-ink'),
            'editorGutter.background':t('--color-paper-3'),'editorLineNumber.foreground':t('--color-muted'),'editorLineNumber.activeForeground':t('--color-ink-2'),
            'editorCursor.foreground':t('--color-accent'),'editor.selectionBackground':t('--color-accent-soft'),'editor.inactiveSelectionBackground':t('--color-hover'),
            'editor.selectionHighlightBackground':t('--color-hover'),'editor.lineHighlightBackground':t('--color-hover'),'editor.lineHighlightBorder':none,
            'editor.findMatchBackground':t('--color-accent-soft'),'editor.findMatchBorder':t('--color-accent'),'editor.findMatchHighlightBackground':t('--color-accent-soft'),
            'editorIndentGuide.background1':t('--color-rule'),'editorIndentGuide.activeBackground1':t('--color-rule-2'),
            'editorBracketMatch.background':none,'editorBracketMatch.border':t('--color-muted'),
            'editorBracketHighlight.foreground1':t('--color-muted'),'editorBracketHighlight.foreground2':t('--color-muted'),'editorBracketHighlight.foreground3':t('--color-muted'),
            'editorBracketHighlight.foreground4':t('--color-muted'),'editorBracketHighlight.foreground5':t('--color-muted'),'editorBracketHighlight.foreground6':t('--color-muted'),
            'editorError.foreground':t('--color-bad'),'editorWarning.foreground':t('--color-accent'),
            'editorWidget.background':t('--color-paper-2'),'editorWidget.border':t('--color-rule-2'),'editorWidget.foreground':t('--color-ink'),
            'editorHoverWidget.background':t('--color-paper-2'),'editorHoverWidget.border':t('--color-rule-2'),
            'editorSuggestWidget.background':t('--color-paper-2'),'editorSuggestWidget.border':t('--color-rule-2'),'editorSuggestWidget.selectedBackground':t('--color-accent-soft'),
            'input.background':t('--color-paper-3'),'input.border':t('--color-field-edge'),'input.foreground':t('--color-ink'),'inputOption.activeBackground':t('--color-accent-soft'),'inputOption.activeBorder':t('--color-accent'),
            'list.hoverBackground':t('--color-hover'),'list.activeSelectionBackground':t('--color-accent-soft'),'list.activeSelectionForeground':t('--color-ink'),'list.focusBackground':t('--color-accent-soft'),
            'menu.background':t('--color-paper-2'),'menu.foreground':t('--color-ink'),'menu.selectionBackground':t('--color-accent-soft'),'menu.selectionForeground':t('--color-ink'),'menu.separatorBackground':t('--color-rule-2'),
            'scrollbarSlider.background':t('--color-rule-2'),'scrollbarSlider.hoverBackground':t('--color-muted'),'scrollbarSlider.activeBackground':t('--color-muted'),
            'focusBorder':none,'foldingBackground':none,'editor.foldBackground':none,'editorOverviewRuler.border':none
        }});
    // `{{var}}` placeholders are not valid JSON, so the body editor must not flag them.
    const L=monaco.languages,json=L.json||monaco.json,ts=L.typescript||monaco.typescript;
    json?.jsonDefaults.setDiagnosticsOptions({validate:false});
    // Scripts run inside an async function (top-level await and return are legal), so only syntax errors are reported.
    ts?.javascriptDefaults.setDiagnosticsOptions({noSemanticValidation:true,noSyntaxValidation:false});
    ts?.javascriptDefaults.setCompilerOptions({allowNonTsExtensions:true,target:ts.ScriptTarget.ES2022});
}
const moBase=()=>({theme:'ribbon',fontFamily:getComputedStyle(document.documentElement).getPropertyValue('--font-outlier'),fontSize:13,lineHeight:21,tabSize:2,insertSpaces:true,
    minimap:{enabled:false},automaticLayout:true,scrollBeyondLastLine:false,wordWrap:'on',padding:{top:8,bottom:8},lineNumbersMinChars:3,glyphMargin:false,
    renderLineHighlight:'none',overviewRulerLanes:0,hideCursorInOverviewRuler:true,overviewRulerBorder:false,fixedOverflowWidgets:true,stickyScroll:{enabled:false},
    bracketPairColorization:{enabled:false},links:false,scrollbar:{verticalScrollbarSize:8,horizontalScrollbarSize:8,useShadows:false},
    unicodeHighlight:{ambiguousCharacters:false,invisibleCharacters:false,nonBasicASCII:false},quickSuggestions:false,suggestOnTriggerCharacters:false});
// Keys the app owns win over Monaco's built-ins (Ctrl+Enter = insert line, Ctrl+L = select line, Ctrl+H = replace, F1 = palette).
function monacoAppKeys(ed,viewer){
    const K=monaco.KeyCode,M=monaco.KeyMod.CtrlCmd,sim=(key,shiftKey)=>()=>onGlobalKey({ctrlKey:true,shiftKey:!!shiftKey,key,preventDefault(){}});
    ed.addCommand(M|K.Enter,sim('Enter'));ed.addCommand(M|K.KeyL,sim('l'));ed.addCommand(M|K.KeyH,sim('h'));ed.addCommand(M|K.Period,sim('.'));
    ed.addCommand(K.F1,()=>openShortcuts());
    if(viewer)ed.addCommand(M|K.KeyF,sim('f'));
}
// The editors keep a small getValue/setValue/refresh API so the rest of the app is unchanged; text is always LF.
function mkEditor(host,language,opts={}){
    if(!window.monaco){const t=document.createElement('textarea');t.className='inp mono';t.rows=12;t.spellcheck=false;t.placeholder=opts.placeholder||'';t.setAttribute('aria-label',opts.ariaLabel||'');host.append(t);return{getValue:()=>t.value,setValue:v=>{t.value=v??''},refresh(){}}}
    const ed=monaco.editor.create(host,{...moBase(),language,value:'',renderLineHighlight:'line',...opts});
    monacoAppKeys(ed,false);
    return{ed,getValue:()=>ed.getValue({preserveBOM:false,lineEnding:'\n'}),setValue:v=>ed.setValue(String(v??'')),refresh:()=>ed.layout()};
}
// One read-only viewer is shared by all response tabs; each tab owns a text model and its scroll/fold state.
const RV={ed:null,host:null,cur:null,dec:null,curDec:null,fmodel:null};
function rvInit(){
    if(RV.ed)return;
    RV.host=document.createElement('div');RV.host.className='rv-host';
    RV.ed=monaco.editor.create(RV.host,{...moBase(),language:'json',readOnly:true,domReadOnly:true,readOnlyMessage:{value:'The response is read-only'},folding:true,showFoldingControls:'always'});
    monacoAppKeys(RV.ed,true);
}
function mountViewer(s){
    rvInit();
    if(RV.cur&&RV.cur!==s&&RV.cur.model&&RV.ed.getModel()===RV.cur.model)RV.cur.viewState=RV.ed.saveViewState();
    const same=RV.cur===s;RV.cur=s;
    if(RV.host.parentElement!==s.bodyEl)s.bodyEl.append(RV.host);
    const want=same&&RV.fmodel?RV.fmodel:s.model;
    if(RV.ed.getModel()!==want){RV.ed.setModel(want);if(want===s.model&&s.viewState)RV.ed.restoreViewState(s.viewState)}
    RV.ed.layout();
}
function disposeModel(s){
    if(s.model){if(RV.cur===s){RV.cur=null;RV.dec?.clear();RV.dec=null}s.model.dispose();s.model=null}
    s.viewState=null;s.folded=false;s.bodyEl.className='mono whitespace-pre-wrap';
}
/** Text of a response as shown (the viewer's text for bodies, the DOM text for messages). */
const respText=s=>s?.model?s.model.getValue():s?.bodyEl.innerText||'';
// Toasts: success and info stay 5 s, warnings 8 s, errors until dismissed. A toast waits while the pointer is on it or the window is unfocused, so it is never missed.
function toast(msg,type='info'){
    const meta={success:['check','Success'],error:['close','Failed'],info:['notifications','Info'],warning:['priority_high','Warning']};
    const k=meta[type]?type:'info',box=$('toastBox'),key=k+'|'+msg,total=k==='error'?0:k==='warning'?8000:5000;
    box.querySelectorAll('.toast').forEach(o=>{if(o.dataset.key===key)o.remove()});
    while(box.children.length>=5)box.firstChild.remove();
    const t=document.createElement('div');t.className=`toast toast-${k}${total?'':' toast-sticky'}`;t.dataset.key=key;t.setAttribute('role',k==='error'?'alert':'status');
    t.innerHTML=`${ic(meta[k][0])}<div class="toast-body"><div class="toast-title">${meta[k][1]}</div><div class="toast-msg"></div></div><button class="toast-x" aria-label="Dismiss notification">${ic('close')}</button><span class="toast-bar"></span>`;
    t.querySelector('.toast-msg').textContent=msg;t.style.setProperty('--toast-ms',total+'ms');
    let left=total,since=0,timer=0;const hold={hover:false,blur:!document.hasFocus()};
    const close=()=>{clearTimeout(timer);window.removeEventListener('focus',onFocus);if(!t.isConnected||t.classList.contains('out'))return;t.classList.add('out');setTimeout(()=>t.remove(),220)};
    const sync=()=>{clearTimeout(timer);const held=hold.hover||hold.blur;t.classList.toggle('paused',held);if(!total)return;if(held){if(since){left-=Date.now()-since;since=0}}else{since=Date.now();timer=setTimeout(close,Math.max(left,800))}};
    const onFocus=()=>{hold.blur=false;sync()};
    t.addEventListener('mouseenter',()=>{hold.hover=true;sync()});t.addEventListener('mouseleave',()=>{hold.hover=false;sync()});
    t.querySelector('.toast-x').addEventListener('click',close);
    if(hold.blur)window.addEventListener('focus',onFocus,{once:true});
    box.appendChild(t);sync();
}
function openM(id){$(id).classList.remove('hidden')}
function closeM(id){$(id).classList.add('hidden')}

// ==================== DIALOGS (replace window.prompt/confirm) ====================
function uiDialog({title,message='',input=null,okText='OK',cancelText='Cancel',danger=false}){
    return new Promise(resolve=>{
        const inp=$('dlgInp'),ok=$('dlgOk'),cancel=$('dlgCancel');
        $('dlgTitle').textContent=title||'';$('dlgMsg').textContent=message;$('dlgMsg').classList.toggle('hidden',!message);
        inp.classList.toggle('hidden',input===null);inp.value=input===null?'':String(input);
        ok.textContent=okText;cancel.textContent=cancelText;ok.className=danger?'btn btn-danger':'btn btn-primary';
        const finish=v=>{closeM('dlgModal');ok.onclick=cancel.onclick=null;document.removeEventListener('keydown',onKey,true);resolve(v)};
        const onKey=e=>{if(e.key==='Enter'){e.preventDefault();e.stopPropagation();ok.click()}else if(e.key==='Escape'){e.preventDefault();e.stopPropagation();cancel.click()}};
        ok.onclick=()=>finish(input===null?true:inp.value);
        cancel.onclick=()=>finish(input===null?false:null);
        document.addEventListener('keydown',onKey,true);
        openM('dlgModal');
        setTimeout(()=>{if(input!==null){inp.focus();inp.select()}else ok.focus()},30);
    });
}
const uiPrompt=(title,def='')=>uiDialog({title,input:def});
const uiConfirm=(message,opts={})=>uiDialog({title:opts.title||'Confirm',message,okText:opts.okText||'OK',danger:!!opts.danger});

// ==================== PERSISTENCE (state.json + API-folder collection files) ====================
let persistTimer=null,persistChain=Promise.resolve();
function collectCollapsed(){const out=[];const walk=items=>items.forEach(i=>{if(i.items){if(i._c)out.push(i.id);walk(i.items)}});walk(S.collections);return out}
function statePayload(){return{environments:S.environments,activeEnv:S.activeEnv,globals:S.globals,globalHeaders:S.globalHeaders,openTabs:S.openTabs,activeId:S.activeId,collapsed:colsReady?collectCollapsed():S.collapsed,collectionOrder:colsReady?S.collections.map(c=>c.id):S.collectionOrder,ui:S.ui}}
function save(){if(!stateLoaded)return;clearTimeout(persistTimer);persistTimer=setTimeout(persistNow,300)}
// Files the user chose to overwrite after a conflict ("Keep mine").
const forceFiles=new Set();
function persistNow(){
    clearTimeout(persistTimer);persistTimer=null;
    if(!stateLoaded)return persistChain;
    const st=statePayload(),cols=colsReady?S.collections:null;
    const force=[...forceFiles];forceFiles.clear();
    persistChain=persistChain.then(async()=>{
        try{
            await NP.state.save(st);
            if(cols)onSaveResult(await NP.collections.save(cols,{force}));
        }catch(e){console.error(e);toast('Save failed: '+errMsg(e),'error')}
    });
    return persistChain;
}

// ---------- save status per collection (sidebar indicator) + conflicts with edits made outside the app
const saveStatus=new Map();   // collection id -> {state:'saved'|'error'|'conflict', at?, msg?}
const conflictOpen=new Set(); // files with a conflict dialog currently open
function setSaveStatus(id,st){saveStatus.set(id,st);const el=document.querySelector(`[data-colstat="${id}"]`);if(el)el.innerHTML=saveStatusHTML(id)}
function saveStatusHTML(id){
    const st=saveStatus.get(id),c=S.collections.find(x=>x.id===id);if(!st)return'';
    const file=c?._file?esc(c._file):'file';
    if(st.state==='saved'&&st.at)return`<span class="text-ok" title="Saved to ${file} at ${esc(new Date(st.at).toLocaleTimeString())}">${ic('check','ms-sm')}</span>`;
    if(st.state==='error')return`<span class="text-bad" title="Save failed: ${esc(st.msg||'')}">${ic('error','ms-sm')}</span>`;
    if(st.state==='conflict')return`<span class="text-accent" title="${file} was changed by another program, not saved">${ic('warning','ms-sm')}</span>`;
    return'';
}
function onSaveResult(r){
    if(!r)return;
    S.collections.forEach(c=>{if(r.files&&r.files[c.id])c._file=r.files[c.id]});
    const now=Date.now(),written=new Set(r.written||[]);
    S.collections.forEach(c=>{
        const conf=(r.conflicts||[]).find(x=>x.id===c.id),err=(r.errors||[]).find(x=>x.id===c.id);
        if(conf)setSaveStatus(c.id,{state:'conflict'});
        else if(err)setSaveStatus(c.id,{state:'error',msg:err.message});
        else if(c._file&&written.has(c._file))setSaveStatus(c.id,{state:'saved',at:now});
        else if(saveStatus.get(c.id)?.state!=='saved')setSaveStatus(c.id,{state:'saved',at:saveStatus.get(c.id)?.at});
    });
    if(r.errors?.length)toast('Save failed: '+r.errors.map(e=>e.message).join('; '),'error');
    if(r.conflicts?.length)resolveConflicts(r.conflicts.map(c=>({id:c.id,file:c.file,name:c.name,mine:c.mine})));
}
/** Each entry: {id, file, name, mine} where `mine` is the app's version of that collection. */
async function resolveConflicts(list){
    for(const c of list){
        if(!c.mine||conflictOpen.has(c.file))continue;
        conflictOpen.add(c.file);
        try{
            const keep=await uiDialog({title:'Collection file changed on disk',okText:'Keep mine',cancelText:'Use disk version',
                message:`"${c.file}" was changed by another program while "${c.name}" had unsaved edits here.\n\nKeep mine — overwrite the file with the version in NovaPulse.\nUse disk version — discard the NovaPulse edits to this collection.`});
            if(keep){
                const mine=c.mine;mine._file=c.file;
                const idx=S.collections.findIndex(x=>x.id===mine.id||x._file===c.file);
                if(idx>=0)S.collections[idx]=mine;else S.collections.push(mine);
                forceFiles.add(c.file);
                const a=S.activeId;S.activeId=null;
                if(a&&fById(a))loadR(a);else{S.openTabs=(S.openTabs||[]).filter(id=>fById(id));resetForm()}
                renderSB();renderTabs();
                await persistNow();
                toast(`Kept your version of "${c.name}"`,'success');
            }else{
                clearTimeout(persistTimer);await persistNow(); // other collections still get saved
                applyLoadResult(await NP.collections.load(),{reset:true});
                toast(`Loaded "${c.file}" from disk`,'info');
            }
        }catch(e){toast(errMsg(e),'error')}
        finally{conflictOpen.delete(c.file)}
    }
}
/** External change: collections with unsaved edits in a changed file -> ask before their edits are lost. */
async function onExternalChange(res){
    if(S.activeId)saveR(true);
    const changed=res.changedFiles||[],prev=res.prevSerialized||{};
    const cands=S.collections.filter(c=>c._file&&changed.includes(c._file)&&prev[c._file]!==undefined&&!conflictOpen.has(c._file))
        .map(c=>({id:c.id,file:c._file,name:c.name,mine:structuredClone(c)}));
    applyLoadResult(res,{changedFiles:changed});
    if(!$('apiDirModal').classList.contains('hidden'))renderApiDirStatus();
    toast('Collections reloaded (changed on disk)','info');
    const dirty=[];
    for(const c of cands){try{if(await NP.collections.serialize(c.mine)!==prev[c.file])dirty.push(c)}catch(e){console.error(e)}}
    if(dirty.length)resolveConflicts(dirty);
}

// ==================== HTTP BRIDGE (replaces fetch/XHR; requests are executed by the main process) ====================
async function bridgeFetch(url,opts={}){
    const id=gid();
    const b=opts.body;
    let body=null;
    if(b&&typeof b==='object'&&b.kind==='formdata')body={kind:'formdata',parts:b.parts};
    else if(b!==undefined&&b!==null)body={kind:'text',data:String(b)};
    const onAbort=()=>NP.http.abort(id);
    if(opts.signal){if(opts.signal.aborted){const e=new Error('Aborted');e.name='AbortError';throw e}opts.signal.addEventListener('abort',onAbort,{once:true})}
    try{
        const r=await NP.http.send({id,url,method:opts.method||'GET',headers:opts.headers||{},body});
        if(r.error){const e=new Error(r.error.message||'Request failed');e.name=r.error.name||'Error';throw e}
        const hm=new Map();
        r.headers.forEach(([k,v])=>{k=k.toLowerCase();hm.set(k,hm.has(k)?hm.get(k)+', '+v:v)});
        const bytes=r.body instanceof Uint8Array?r.body:new Uint8Array(r.body||[]);
        const decode=()=>new TextDecoder('utf-8').decode(bytes);
        return{ok:r.ok,status:r.status,statusText:r.statusText,url:r.url,durationMs:r.durationMs,
            headers:{get:k=>hm.has(String(k).toLowerCase())?hm.get(String(k).toLowerCase()):null,forEach:fn=>hm.forEach((v,k)=>fn(v,k))},
            text:()=>Promise.resolve(decode()),json:()=>Promise.resolve(JSON.parse(decode())),
            arrayBuffer:()=>Promise.resolve(bytes.buffer.slice(bytes.byteOffset,bytes.byteOffset+bytes.byteLength)),
            blob:()=>Promise.resolve(new Blob([bytes],{type:hm.get('content-type')||'application/octet-stream'}))};
    }finally{if(opts.signal)opts.signal.removeEventListener('abort',onAbort)}
}
const smartFetch=bridgeFetch;

// SSE streams are also run by the main process; events are dispatched here by stream id.
const sseHandlers=new Map();
function sseStart(req,handler){const id=gid();sseHandlers.set(id,handler);NP.sse.start({...req,id}).catch(e=>{sseHandlers.delete(id);handler({id,type:'error',message:errMsg(e)})});return id}
function sseStop(id){if(id)NP.sse.stop(id).catch(()=>{})}
function onSseEvent(m){const h=sseHandlers.get(m&&m.id);if(!h)return;if(m.type==='end'||m.type==='error')sseHandlers.delete(m.id);h(m)}

// ==================== BINARY/FILE DOWNLOAD DETECTION ====================
const BIN_CT_RE=/^(application\/(zip|x-zip-compressed|vnd\.openxmlformats-officedocument\.[\w.-]+|vnd\.ms-excel|vnd\.ms-powerpoint|msword|pdf|octet-stream|x-tar|gzip|x-7z-compressed|vnd\.rar)|image\/|audio\/|video\/|font\/)/i;
const CT_EXT={'application/zip':'zip','application/x-zip-compressed':'zip','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet':'xlsx','application/vnd.openxmlformats-officedocument.wordprocessingml.document':'docx','application/vnd.openxmlformats-officedocument.presentationml.presentation':'pptx','application/vnd.ms-excel':'xls','application/msword':'doc','application/pdf':'pdf','application/x-tar':'tar','application/gzip':'gz','application/x-7z-compressed':'7z','application/vnd.rar':'rar','image/png':'png','image/jpeg':'jpg','image/gif':'gif','image/webp':'webp','image/svg+xml':'svg'};
function isBinaryResp(ct,cd){return /attachment/i.test(cd||'')||BIN_CT_RE.test(ct||'')}
function cdFilename(cd){if(!cd)return'';let m=/filename\*=(?:UTF-8'')?([^;]+)/i.exec(cd);if(m)try{return decodeURIComponent(m[1].trim().replace(/^"|"$/g,''))}catch(e){}m=/filename="?([^";]+)"?/i.exec(cd);return m?m[1].trim():''}
function guessFilename(cd,ct){const fromCd=cdFilename(cd);if(fromCd)return fromCd;const ext=CT_EXT[(ct||'').split(';')[0].trim().toLowerCase()]||'bin';return`response.${ext}`}
async function dlBlob(blob,filename){return NP.files.saveDownload(filename,new Uint8Array(await blob.arrayBuffer()))}
async function reDownload(){const s=curResp();if(!s?.blob)return;try{const p=await NP.dialog.saveFile(s.filename||'response.bin',new Uint8Array(await s.blob.arrayBuffer()));if(p)toast('Saved to '+p,'success')}catch(e){toast(errMsg(e),'error')}}
function showSavedFile(){const s=curResp();if(s?.savedPath)NP.files.show(s.savedPath)}
function renderBinaryResp(s,blob,filename,ct,savedPath){s.blob=blob;s.filename=filename;s.savedPath=savedPath||'';s.raw='';s.bodyEl.innerHTML=`<div class="empty">${ic('deployed_code','ms-lg text-muted')}<p class="empty-title mt-2 mono break-all">${esc(filename)}</p><p class="hint mt-1 mono">${esc(ct||'application/octet-stream')}</p><p class="hint mono">${fmtB(blob.size)}</p><p class="hint mt-3">Binary content can't be displayed here.</p>${savedPath?`<p class="hint text-ok mt-2 break-all">Saved to ${esc(savedPath)}</p>`:''}<div class="mt-4 flex gap-2 justify-center">${savedPath?`<button onclick="showSavedFile()" class="btn">${ic('folder_open','ms-sm')}Show in folder</button>`:''}<button onclick="reDownload()" class="btn btn-primary">${ic('download','ms-sm')}Save as</button></div></div>`}

// ==================== LARGE TEXT RESPONSES ====================
// The viewer virtualises lines, so big bodies stay responsive. Above PRETTY_MAX the JSON is shown as received (no re-format); above VIEW_MAX it is cut for display.
const PRETTY_MAX=10_000_000,VIEW_MAX=20_000_000;
function renderTextBody(s,text){
    disposeModel(s);s.raw=text;
    if(!window.monaco){s.bodyEl.textContent=text.length>VIEW_MAX?text.slice(0,VIEW_MAX)+'\n…':text;return}
    let shown=text,lang='plaintext',pretty=false;
    if(text.length<=PRETTY_MAX){try{shown=JSON.stringify(JSON.parse(text),null,2);lang='json';pretty=true}catch{}}
    if(!pretty&&/^\s*[{[]/.test(text))lang='json';
    const cut=shown.length>VIEW_MAX;if(cut)shown=shown.slice(0,VIEW_MAX)+'\n…';
    s.model=monaco.editor.createModel(shown,lang);
    s.bodyEl.className='rv';s.bodyEl.replaceChildren();
    if(cut||(!pretty&&text.length>PRETTY_MAX)){
        const note=document.createElement('div');note.className='resp-note';
        note.innerHTML=`Large response (${fmtB(new Blob([text]).size)}) — ${cut?'first 20 MB shown':'shown as received, not re-formatted'}. Copy and Save include everything.<button onclick="saveRespText()">Save to file…</button>`;
        s.bodyEl.append(note);
    }
    if(s===curResp())mountViewer(s);
}
async function saveRespText(){const s=curResp();if(!s?.raw)return;const isJson=/^\s*[{[]/.test(s.raw);try{const p=await NP.dialog.saveFile(`response.${isJson?'json':'txt'}`,new TextEncoder().encode(s.raw));if(p)toast('Saved to '+p,'success')}catch(e){toast(errMsg(e),'error')}}

// ==================== VARIABLES ====================
const DYN_VARS={$guid:()=>crypto.randomUUID(),$randomUUID:()=>crypto.randomUUID(),$timestamp:()=>String(Math.floor(Date.now()/1000)),$isoTimestamp:()=>new Date().toISOString(),$randomInt:()=>String(Math.floor(Math.random()*1001))};
function rv(s,V){if(typeof s!=='string')return s;const a=V||baseVars();return s.replace(/\{\{\s*([^{}\s]+)\s*\}\}/g,(m,k)=>a[k]!==undefined?String(a[k]):DYN_VARS[k]?DYN_VARS[k]():m)}
function baseVars(){const env=S.environments[S.activeEnv];return{...S.globals,...(env?env.variables:{})}}
// Precedence: collection variables (file) < globals (runtime values, e.g. set by scripts) < active environment.
function varsFor(req){const env=S.environments[S.activeEnv];return{...(req?._vars||{}),...S.globals,...(env?env.variables:{})}}
function collVarsOf(col){const o={};(col?.vars||[]).forEach(v=>{if(v&&v.key&&v.enabled!==false)o[v.key]=v.value});return o}
function curEnvName(){return S.environments[S.activeEnv]?.name||''}
function envOptions(){return S.environments.map((e,i)=>`<option value="${i}" ${i===S.activeEnv?'selected':''}>${esc(e.name)}</option>`).join('')}
function openVars(){$('envSel').innerHTML=envOptions();renderVL();renderGVL();openM('varsModal')}
function updEnvSel(){$('gEnvSel').innerHTML=envOptions()}
function onEnvChanged(){updateGHBadge();updateGHInheritDisplay()}
function syncVarsFromDOM(){
    const env=S.environments[S.activeEnv];if(!env)return;
    const nv={},vv=document.querySelectorAll('[data-vv]');
    document.querySelectorAll('[data-vk]').forEach((inp,i)=>{const k=inp.value.trim();if(k)nv[k]=vv[i].value});
    env.variables=nv;
    const ng={},gv=document.querySelectorAll('[data-gvv]');
    document.querySelectorAll('[data-gvk]').forEach((inp,i)=>{const k=inp.value.trim();if(k)ng[k]=gv[i].value});
    S.globals=ng;
}
function switchEnv(){syncVarsFromDOM();S.activeEnv=+$('envSel').value;renderVL();updEnvSel();onEnvChanged();save()}
async function addEnv(){const n=await uiPrompt('New environment name:');if(!n||!n.trim())return;syncVarsFromDOM();S.environments.push({name:n.trim(),variables:{}});S.activeEnv=S.environments.length-1;openVars();updEnvSel();onEnvChanged();save()}
async function delEnv(){if(S.environments.length<=1)return toast('Last env','warning');if(!await uiConfirm(`Delete environment "${curEnvName()}"?`,{okText:'Delete',danger:true}))return;S.environments.splice(S.activeEnv,1);S.activeEnv=0;openVars();updEnvSel();onEnvChanged();save()}
function renderVL(){const env=S.environments[S.activeEnv],c=$('varList'),e=Object.entries(env.variables);c.innerHTML=e.length?e.map(([k,v],i)=>`<div class="flex gap-2 items-center"><input type="text" value="${esc(k)}" aria-label="Variable name" class="flex-1 inp mono" data-vk="${i}"><input type="text" value="${esc(String(v))}" aria-label="Variable value" class="flex-1 inp mono" data-vv="${i}"><button onclick="rmVar(${i})" class="icon-btn danger" title="Remove" aria-label="Remove variable">${ic('close')}</button></div>`).join(''):'<div class="empty">No variables yet. Add one below.</div>'}
const uniqKey=(obj,base)=>{let i=Object.keys(obj).length,k=base+i;while(k in obj)k=base+(++i);return k};
function addVar(){syncVarsFromDOM();const vars=S.environments[S.activeEnv].variables;vars[uniqKey(vars,'var')]='';renderVL();renderGVL()}
function rmVar(i){syncVarsFromDOM();const k=Object.keys(S.environments[S.activeEnv].variables);delete S.environments[S.activeEnv].variables[k[i]];renderVL();renderGVL();save()}
function renderGVL(){const c=$('gVarList'),e=Object.entries(S.globals||{});c.innerHTML=e.length?e.map(([k,v],i)=>`<div class="flex gap-2 items-center"><input type="text" value="${esc(k)}" aria-label="Variable name" class="flex-1 inp mono" data-gvk="${i}"><input type="text" value="${esc(String(v))}" aria-label="Variable value" class="flex-1 inp mono" data-gvv="${i}"><button onclick="rmGVar(${i})" class="icon-btn danger" title="Remove" aria-label="Remove variable">${ic('close')}</button></div>`).join(''):'<div class="empty">No global variables yet. Add one below.</div>'}
function addGVar(){syncVarsFromDOM();S.globals[uniqKey(S.globals,'global')]='';renderVL();renderGVL()}
function rmGVar(i){syncVarsFromDOM();const k=Object.keys(S.globals||{});delete S.globals[k[i]];renderVL();renderGVL();save()}
function saveVars(){syncVarsFromDOM();save();toast('Saved','success')}

// ==================== GLOBAL HEADERS ====================
function ghApplies(h){return h.enabled!==false&&!!h.key&&(h.scope!=='env'||!h.envName||h.envName===curEnvName())}
function openGHModal(){renderGHList();openM('ghModal')}
function ghScopeOptions(h){const cur=h.scope==='env'&&h.envName?'env:'+h.envName:'all';const names=[...new Set([...S.environments.map(e=>e.name),...(h.envName?[h.envName]:[])])];return`<option value="all" ${cur==='all'?'selected':''}>All</option>`+names.map(n=>`<option value="${esc('env:'+n)}" ${cur==='env:'+n?'selected':''}>Env: ${esc(n)}</option>`).join('')}
function renderGHList(){
    const c=$('ghList');
    if(!S.globalHeaders.length){c.innerHTML='<div class="empty">No global headers yet. Add one below.</div>';updateGHBadge();return}
    c.innerHTML=S.globalHeaders.map((h,i)=>`
        <div class="gh-row flex items-center gap-3 px-4 py-2">
            <input type="checkbox" class="gh-en w-8 flex-shrink-0" aria-label="Enabled" data-ghi="${i}" ${h.enabled!==false?'checked':''}>
            <input type="text" class="kk flex-1 inp mono" aria-label="Header name" data-ghk="${i}" value="${esc(h.key||'')}" placeholder="Header-Name">
            <input type="text" class="kvl flex-1 inp mono" aria-label="Header value" data-ghv="${i}" value="${esc(h.value||'')}" placeholder="Value or {{var}}">
            <select class="gh-scope inp w-32 flex-shrink-0" aria-label="Scope" data-ghs="${i}">${ghScopeOptions(h)}</select>
            <button onclick="rmGH(${i})" class="icon-btn danger flex-shrink-0" title="Remove" aria-label="Remove header">${ic('close')}</button>
        </div>
    `).join('');
    updateGHBadge();
}
// Reads the modal rows back into state so add/remove don't discard what the user already typed.
function syncGHFromDOM(){
    const rows=document.querySelectorAll('[data-ghk]');if(!rows.length)return;
    S.globalHeaders=[...rows].map((inp,i)=>{
        const sc=document.querySelector(`[data-ghs="${i}"]`)?.value||'all';
        const h={key:inp.value.trim(),value:document.querySelector(`[data-ghv="${i}"]`)?.value||'',enabled:document.querySelector(`[data-ghi="${i}"]`)?.checked!==false,scope:sc.startsWith('env:')?'env':'all'};
        if(h.scope==='env')h.envName=sc.slice(4);
        return h;
    });
}
function addGH(key='',value=''){const open=!$('ghModal').classList.contains('hidden');if(open)syncGHFromDOM();S.globalHeaders.push({key,value,enabled:true,scope:'all'});renderGHList();if(!open)saveGH()}
function rmGH(i){syncGHFromDOM();S.globalHeaders.splice(i,1);renderGHList()}
function saveGH(){
    syncGHFromDOM();
    S.globalHeaders=S.globalHeaders.filter(h=>h.key);
    save();updateGHBadge();updateGHInheritDisplay();toast('Global headers saved','success');
}
function exportGH(){
    syncGHFromDOM();
    const obj={};S.globalHeaders.filter(h=>h.enabled&&h.key).forEach(h=>obj[h.key]=h.value);
    NP.clipboard.writeText(JSON.stringify(obj,null,2)).then(()=>toast('Copied as JSON','success'));
}
function updateGHBadge(){
    const enabled=S.globalHeaders.filter(h=>h.enabled!==false&&h.key).length;
    const applying=S.globalHeaders.filter(ghApplies).length;
    const badge=$('ghBadgeCount');const inherit=$('ghInheritBadge');
    $('ghCount').textContent=enabled;
    if(enabled>0){badge.textContent=enabled;badge.classList.remove('hidden')}else badge.classList.add('hidden');
    if(applying>0){inherit.textContent='+'+applying;inherit.classList.remove('hidden')}else inherit.classList.add('hidden');
}
function updateGHInheritDisplay(){
    const box=$('ghInheritBox');const list=$('ghInheritList');
    const activeGH=S.globalHeaders.filter(ghApplies);
    if(!activeGH.length){box.classList.add('hidden');return}
    box.classList.remove('hidden');
    list.innerHTML=activeGH.map(h=>`
        <div class="flex items-center gap-2 text-xs">
            ${ic('check','ms-sm text-ok')}
            <span class="mono text-cool">${esc(h.key)}</span>
            <span class="text-muted">:</span>
            <span class="mono text-ink-2 truncate">${esc(h.value.substring(0,50))}${h.value.length>50?'...':''}</span>
            ${h.scope==='env'&&h.envName?`<span class="chip">env: ${esc(h.envName)}</span>`:''}
        </div>
    `).join('');
}
function hdrDel(h,name){const n=String(name).toLowerCase();Object.keys(h).forEach(k=>{if(k.toLowerCase()===n)delete h[k]})}
function hdrHas(h,name){const n=String(name).toLowerCase();return Object.keys(h).some(k=>k.toLowerCase()===n)}
// Build merged headers: global + request (request overrides global; header names are case-insensitive)
function buildHeaders(reqHeaders,V){
    const merged={};
    S.globalHeaders.filter(ghApplies).forEach(h=>{const k=rv(h.key,V);hdrDel(merged,k);merged[k]=rv(h.value,V)});
    (reqHeaders||[]).filter(h=>h.enabled&&h.key).forEach(h=>{const k=rv(h.key,V);hdrDel(merged,k);merged[k]=rv(h.value,V)});
    return merged;
}

// ==================== AUTH PREFIX ====================
function setAuthPrefix(prefix){
    $('authPrefix').value=prefix;
    updateAuthPrefixPills();
    updateAuthPreview();
}
function updateAuthPrefixPills(){
    const val=$('authPrefix').value;
    document.querySelectorAll('.auth-prefix-pill').forEach(p=>{
        p.classList.toggle('active',p.dataset.prefix===val);
    });
    updateAuthPreview();
}
function updateAuthPreview(){
    const prefix=$('authPrefix').value;
    const token=$('aTok').value||'<token>';
    const headerName=$('authHeaderName').value||'Authorization';
    const val=prefix?(prefix+' '+token):token;
    $('authPreview').textContent=`${headerName}: ${val.substring(0,60)}${val.length>60?'...':''}`;
}

// ==================== SIDEBAR ====================
function renderSlot(containerId,index){return`<div class="drop-slot" data-container="${containerId}" data-index="${index}" ondragover="onSlotDragOver(event)" ondragleave="onSlotDragLeave(event)" ondrop="onSlotDrop(event)"></div>`}
function renderSB(){const c=$('sb'),s=$('searchInp').value.toLowerCase(),noQ=!s;let h='';S.collections.forEach((col,i)=>{if(noQ)h+=renderSlot('root',i);h+=renderTree(col,s,0)});if(noQ)h+=renderSlot('root',S.collections.length);c.innerHTML=h||'<div class="empty">No collections yet. Create one below.</div>';$('collInfo').textContent=cntR(S.collections)+' requests';updApiDirLabel()}
function renderTree(item,q,d){
    if(item.items!==undefined){const noQ=!q;let ch='';item.items.forEach((c,i)=>{if(noQ)ch+=renderSlot(item.id,i);ch+=renderTree(c,q,d+1)});if(noQ)ch+=renderSlot(item.id,item.items.length);if(q&&!item.name.toLowerCase().includes(q)&&!ch.includes('sidebar-item'))return'';
    const fileHint=d===0&&item._file?` — ${esc(item._file)}`:'';
    const badges=(item.auth&&item.auth.type!=='inherit'?`<span class="text-muted" title="Has its own auth">${ic('key','ms-sm')}</span>`:'')+((item.preScript||'').trim()||(item.testScript||'').trim()?`<span class="text-muted" title="Has scripts">${ic('data_object','ms-sm')}</span>`:'');
    const stat=d===0?`<span class="col-stat" data-colstat="${item.id}">${saveStatusHTML(item.id)}</span>`:'';
    return`<div class="folder ${item._c?'folder-collapsed':''}" data-id="${item.id}"><div class="sidebar-item group" data-id="${item.id}" tabindex="0" role="button" draggable="true" ondragstart="onDragStart(event,'${item.id}')" ondragover="onFolderDragOver(event,'${item.id}')" ondragleave="onDragLeave(event)" ondrop="onFolderDrop(event,'${item.id}')" ondragend="onDragEnd(event)" style="padding-left:${8+d*14}px" onclick="togF('${item.id}')" oncontextmenu="ctx(event,'${item.id}','f')" title="${esc(item.name)}${fileHint}">${ic('chevron_right','chev')}<span class="text-muted">${ic(d===0?'folder_copy':'folder','ms-sm')}</span><span class="flex-1 truncate">${esc(item.name)}</span>${badges}${stat}<span class="text-muted text-xs mono">${item.items.length}</span></div><div class="folder-children" style="max-height:${item._c?0:9999}px">${ch}</div></div>`}
    if(q&&!item.name.toLowerCase().includes(q)&&!(item.url||'').toLowerCase().includes(q))return'';
    const m=item.method||'GET',act=S.activeId===item.id,isMcp=m==='MCP'||m==='SSE';
    return`<div class="sidebar-item ${act?'active':''}" data-id="${item.id}" tabindex="0" role="button" draggable="true" ondragstart="onDragStart(event,'${item.id}')" ondragend="onDragEnd(event)" style="padding-left:${8+d*14}px" onclick="loadR('${item.id}')" oncontextmenu="ctx(event,'${item.id}','r')" title="${esc(item.name||'Untitled')}${item.url?' — '+esc(item.url):''}">${isMcp?`<span class="mcp-badge flex-shrink-0">${esc(m)}</span>`:`<span class="meth method-${esc(m)} w-12">${esc(m)}</span>`}<span class="truncate flex-1">${esc(item.name||'Untitled')}</span></div>`}
function cntR(items){let c=0;items.forEach(i=>{if(i.items)c+=cntR(i.items);else c++});return c}
function updApiDirLabel(){const el=$('apiDirLabel');if(!el)return;const d=lastLoad.dir||apiInfo?.apiDetailsDir||'';el.textContent=d||'';el.title='API details folder: '+d}

// ==================== DRAG & DROP REORDER ====================
let dragId=null;
function locateItem(id){const ci=S.collections.findIndex(c=>c.id===id);if(ci!==-1)return{arr:S.collections,idx:ci};const r=fParent(id);if(r)return{arr:r.p.items,idx:r.idx};return null}
function containerArr(containerId){if(containerId==='root')return S.collections;const f=fById(containerId);return f&&f.items?f.items:null}
function isDescendant(srcId,targetId){const src=fById(srcId);if(!src||!src.items)return false;const stack=[...src.items];while(stack.length){const it=stack.pop();if(it.id===targetId)return true;if(it.items)stack.push(...it.items)}return false}
function clearDropClasses(){document.querySelectorAll('.sidebar-item').forEach(el=>el.classList.remove('drop-inside'));document.querySelectorAll('.drop-slot').forEach(el=>el.classList.remove('slot-active'))}
function onDragStart(ev,id){dragId=id;ev.dataTransfer.effectAllowed='move';try{ev.dataTransfer.setData('text/plain',id)}catch(e){}ev.currentTarget.classList.add('dragging')}
function onDragLeave(ev){ev.currentTarget.classList.remove('drop-inside')}
function onDragEnd(ev){ev.currentTarget.classList.remove('dragging');clearDropClasses();dragId=null}
function onFolderDragOver(ev,folderId){if(!dragId||dragId===folderId||isDescendant(dragId,folderId))return;ev.preventDefault();ev.dataTransfer.dropEffect='move';ev.currentTarget.classList.add('drop-inside')}
function onFolderDrop(ev,folderId){ev.preventDefault();ev.stopPropagation();ev.currentTarget.classList.remove('drop-inside');if(dragId&&dragId!==folderId)moveItem(dragId,folderId);dragId=null}
function onSlotDragOver(ev){if(!dragId)return;ev.preventDefault();ev.dataTransfer.dropEffect='move';ev.currentTarget.classList.add('slot-active')}
function onSlotDragLeave(ev){ev.currentTarget.classList.remove('slot-active')}
function onSlotDrop(ev){ev.preventDefault();ev.stopPropagation();const el=ev.currentTarget;el.classList.remove('slot-active');const containerId=el.dataset.container,index=+el.dataset.index;if(dragId)moveToSlot(dragId,containerId,index);dragId=null}
function onSbDragOver(ev){if(dragId)ev.preventDefault()}
function onSbDrop(ev){ev.preventDefault();if(ev.target.closest('.sidebar-item')||ev.target.closest('.drop-slot'))return;if(dragId){const loc=locateItem(dragId);if(loc){if(loc.arr===S.collections&&S.collections.length===1){dragId=null;return}const[item]=loc.arr.splice(loc.idx,1);if(S.collections.length)S.collections[0].items.push(item);else S.collections.push({id:gid(),name:'My Workspace',items:[item]});save();renderSB()}}dragId=null}
function moveItem(srcId,targetId){if(srcId===targetId)return;const target=fById(targetId);if(!target||!target.items)return;if(isDescendant(srcId,targetId)){toast("Can't move a folder into its own subfolder",'warning');return}const srcLoc=locateItem(srcId);if(!srcLoc)return;if(srcLoc.arr===S.collections&&S.collections.length===1){toast('At least one collection is required','warning');return}const[item]=srcLoc.arr.splice(srcLoc.idx,1);target.items.push(item);target._c=false;save();renderSB()}
function moveToSlot(srcId,containerId,index){const arr=containerArr(containerId);if(!arr)return;if(containerId!=='root'&&(srcId===containerId||isDescendant(srcId,containerId))){toast("Can't move a folder into its own subfolder",'warning');return}const srcLoc=locateItem(srcId);if(!srcLoc)return;
    // Top level = collection files: only folders can live there.
    if(containerId==='root'&&!srcLoc.arr[srcLoc.idx].items){toast('Only folders can be placed at the top level (each top-level folder is a collection file)','warning');return}
    if(srcLoc.arr===S.collections&&arr!==S.collections&&S.collections.length===1){toast('At least one collection is required','warning');return}
    const sameArr=srcLoc.arr===arr;const[item]=srcLoc.arr.splice(srcLoc.idx,1);let insertIdx=index;if(sameArr&&srcLoc.idx<index)insertIdx-=1;arr.splice(insertIdx,0,item);save();renderSB()}
function togF(id){const i=fById(id);if(i){i._c=!i._c;renderSB();save()}}
function fById(id,items){items=items||S.collections;for(const i of items){if(i.id===id)return i;if(i.items){const f=fById(id,i.items);if(f)return f}}return null}
function fParent(id,items){items=items||S.collections;for(const i of items){if(i.items){for(let j=0;j<i.items.length;j++)if(i.items[j].id===id)return{p:i,idx:j};const f=fParent(id,i.items);if(f)return f}}return null}
function topLevelOf(id){return S.collections.find(c=>c.id===id||fById(id,c.items||[]))||null}
function newR(m='GET',nm='New Request'){return{id:gid(),name:nm,method:m,url:'',params:[],pathVars:[],headers:[],body:{type:'none',json:'',formData:[],urlEncoded:[],raw:''},auth:{type:'inherit',bearer:'',prefix:'Bearer',headerName:'Authorization',basicUser:'',basicPass:'',akN:'',akV:'',akI:'header'},preScript:'',testScript:'',mcpCfg:{method:'tools/call',params:'{}',custom:''}}}
function addReq(fid){const r=newR();if(fid){const f=fById(fid);if(f?.items){f.items.push(r);f._c=false}}else if(S.collections.length)S.collections[0].items.push(r);save();renderSB();loadR(r.id)}
function addMcpReq(fid){const r=newR('MCP','New MCP Call');r.url='http://localhost:3000';r.body.type='json';r.mcpCfg.params=JSON.stringify({name:"example",arguments:{}},null,2);if(fid){const f=fById(fid);if(f?.items){f.items.push(r);f._c=false}}else if(S.collections.length)S.collections[0].items.push(r);save();renderSB();loadR(r.id)}
async function addFolder(pid){$('ctxMenu').classList.add('hidden');const n=await uiPrompt('Folder name:','New Folder');if(!n||!n.trim())return;const f={id:gid(),name:n.trim(),items:[],_c:false};if(pid){const p=fById(pid);if(p?.items){p.items.push(f);p._c=false}}else if(S.collections.length)S.collections[0].items.push(f);save();renderSB()}
async function addCollection(){$('ctxMenu').classList.add('hidden');const n=await uiPrompt('Collection name (saved as a new file in the API folder):','New Collection');if(!n||!n.trim())return;S.collections.push({id:gid(),name:n.trim(),items:[],_c:false});save();renderSB();toast('Collection created','success')}
function revealColl(id){$('ctxMenu').classList.add('hidden');const c=S.collections.find(x=>x.id===id);if(c?._file)NP.collections.reveal(c._file).catch(e=>toast(errMsg(e),'error'));else toast('Not saved to disk yet','warning')}
function ctx(ev,id,type){ev.preventDefault();ev.stopPropagation();const m=$('ctxMenu');const isTop=S.collections.some(c=>c.id===id);const item=(icon,label,fn,cls='')=>`<button type="button" class="menu-item ${cls}" onclick="${fn}">${ic(icon,'ms-sm')}${label}</button>`;const sep='<div class="menu-sep"></div>';const delItem=item('delete','Delete',`del('${id}')`,'danger');
    m.innerHTML=type==='f'
        ?item('add','Request',`addReq('${id}')`)+item('hub','MCP',`addMcpReq('${id}')`)+item('create_new_folder','Subfolder',`addFolder('${id}')`)+sep+item('settings','Settings (auth, scripts'+(isTop?', variables':'')+')',`openFolderSettings('${id}')`)+item('edit','Rename',`startRen('${id}')`)+item('content_copy','Duplicate',`dupe('${id}')`)+(isTop?sep+item('folder_copy','New collection','addCollection()')+item('folder_open','Show file in Explorer',`revealColl('${id}')`):'')+sep+delItem
        :item('edit','Rename',`startRen('${id}')`)+item('content_copy','Duplicate',`dupe('${id}')`)+sep+delItem;
    m.style.left=ev.clientX+'px';m.classList.remove('hidden');m.style.top=Math.max(4,Math.min(ev.clientY,window.innerHeight-m.offsetHeight-8))+'px'}
function startRen(id){$('ctxMenu').classList.add('hidden');const i=fById(id);if(!i)return;renTgt=id;$('renInp').value=i.name;openM('renModal');setTimeout(()=>$('renInp').focus(),100)}
function doRename(){if(!renTgt)return;const i=fById(renTgt);if(i)i.name=$('renInp').value.trim()||i.name;save();renderSB();renderTabs();renderRespTabs();closeM('renModal');renTgt=null}
function dupe(id){$('ctxMenu').classList.add('hidden');if(S.activeId)saveR(true);const r=fParent(id);if(!r){const idx=S.collections.findIndex(c=>c.id===id);if(idx!==-1){const cl=JSON.parse(JSON.stringify(S.collections[idx]));reId(cl);delete cl._file;cl.name+=' (copy)';S.collections.splice(idx+1,0,cl)}}else{const cl=JSON.parse(JSON.stringify(r.p.items[r.idx]));reId(cl);cl.name+=' (copy)';r.p.items.splice(r.idx+1,0,cl)}save();renderSB()}
function reId(i){i.id=gid();if(i.items)i.items.forEach(reId)}
function collectIds(id){const item=fById(id);const ids=[id];if(item&&item.items)item.items.forEach(ch=>ids.push(...collectIds(ch.id)));return ids}
async function del(id){$('ctxMenu').classList.add('hidden');const it=fById(id);if(!it)return;const top=S.collections.find(c=>c.id===id);
    const msg=top?`Delete collection "${it.name}"?${top._file?`\n\nIts file "${top._file}" will be moved to the Recycle Bin.`:''}`:`Delete "${it.name}"?`;
    if(!await uiConfirm(msg,{okText:'Delete',danger:true,title:'Delete'}))return;
    const removedIds=collectIds(id);const ti=S.collections.findIndex(c=>c.id===id);if(ti!==-1){S.collections.splice(ti,1);if(!S.collections.length)S.collections=[{id:gid(),name:'My Workspace',items:[]}]}else{const r=fParent(id);if(r)r.p.items.splice(r.idx,1)}
    const wasActive=S.activeId&&removedIds.includes(S.activeId);
    removedIds.forEach(rid=>{if(RESP.has(rid))closeRespTab(rid)});
    S.openTabs=(S.openTabs||[]).filter(t=>!removedIds.includes(t));
    if(wasActive){S.activeId=null;if(S.openTabs.length)loadR(S.openTabs[S.openTabs.length-1]);else resetForm()}
    save();renderSB();renderTabs()}

// ==================== LOAD / SAVE REQ ====================
function loadR(id){const r=fById(id);if(!r||r.items)return;if(S.activeId)saveR(true);if(!S.openTabs)S.openTabs=[];if(!S.openTabs.includes(id))S.openTabs.push(id);S.activeId=id;
    fillForm(r);
    renderSB();renderTabs();save();
    // Show this request's response tab if it has one.
    if(RESP.has(id)&&activeRespId!==id){activeRespId=id;renderResp()}else syncSendBtn()}
function fillForm(r){
    $('mSel').value=r.method||'GET';if(!$('mSel').value)$('mSel').value='GET';$('urlInp').value=r.url||'';updMC();handleMC();
    pvCache=new Map((r.pathVars||[]).map(v=>[v.key,v.value]));$('pvList').innerHTML='';syncPathVarRows();
    $('pList').innerHTML='';(r.params?.length?r.params:[{key:'',value:'',enabled:true}]).forEach(p=>addP(p.key,p.value,p.enabled!==false));
    $('hList').innerHTML='';(r.headers?.length?r.headers:[{key:'',value:'',enabled:true}]).forEach(h=>addH(h.key,h.value,h.enabled!==false));
    const b=r.body||{};const bt=b.type||'none';document.querySelectorAll('[name="bType"]').forEach(rb=>rb.checked=rb.value===bt);swBT();
    Ed.bj.setValue(b.json||'');Ed.br.setValue(b.raw||'');$('fdList').innerHTML='';(b.formData||[]).forEach(f=>addFD(f.key,f.value,f.type,f.enabled!==false));$('ueList').innerHTML='';(b.urlEncoded||[]).forEach(f=>addUE(f.key,f.value,f.enabled!==false));
    const a=r.auth||{};const at=a.type||'none';document.querySelectorAll('[name="aType"]').forEach(rb=>rb.checked=rb.value===at);swAT();
    $('aTok').value=a.bearer||'';
    $('authPrefix').value=a.prefix??'Bearer';
    $('authHeaderName').value=a.headerName||'Authorization';
    updateAuthPrefixPills();updateAuthPreview();
    $('aUser').value=a.basicUser||'';$('aPass').value=a.basicPass||'';
    $('akN').value=a.akN||'';$('akV').value=a.akV||'';$('akI').value=a.akI==='query'?'query':'header';
    Ed.pre.setValue(r.preScript||'');Ed.test.setValue(r.testScript||'');
    const mc=r.mcpCfg||{};$('mcpMSel').value=mc.method||'tools/call';if(!$('mcpMSel').value)$('mcpMSel').value='tools/call';Ed.mcpP.setValue(mc.params??'{}');$('mcpCustM').value=mc.custom||'';$('mcpCustDiv').classList.toggle('hidden',$('mcpMSel').value!=='custom');
    updateGHInheritDisplay();renderInheritInfo();setTimeout(()=>Object.values(Ed).forEach(e=>e.refresh()),50)}

// ---------- path variables (/:name in the URL)
let pvCache=new Map(); // keeps typed values while the URL is being edited
function pathVarNames(url){const out=[];String(url||'').split(/[?#]/)[0].replace(/\/:([A-Za-z_][\w-]*)/g,(m,k)=>{if(!out.includes(k))out.push(k);return m});return out}
function syncPathVarRows(){
    document.querySelectorAll('#pvList .pv-row').forEach(r=>pvCache.set(r.dataset.key,r.querySelector('.pvv').value));
    const names=pathVarNames($('urlInp').value);
    $('pvBox').classList.toggle('hidden',!names.length);
    const cur=[...document.querySelectorAll('#pvList .pv-row')].map(r=>r.dataset.key);
    if(cur.join('/')===names.join('/'))return;
    $('pvList').innerHTML=names.map(k=>`<div class="pv-row flex items-center gap-2" data-key="${esc(k)}"><span class="w-48 inp mono text-cool truncate flex items-center">:${esc(k)}</span><input type="text" class="pvv flex-1 inp mono" aria-label="Value for ${esc(k)}" placeholder="Value or {{variable}}" value="${esc(pvCache.get(k)??'')}"></div>`).join('');
}
function getPathVars(){return[...document.querySelectorAll('#pvList .pv-row')].map(r=>({key:r.dataset.key,value:r.querySelector('.pvv').value}))}
// Values typed in the form win; stored entries not in the URL (and empty new ones) are kept as they were, so viewing never changes the file.
function mergePathVars(stored,dom){const d=new Map(dom.map(v=>[v.key,v.value]));const out=(stored||[]).map(v=>d.has(v.key)?{key:v.key,value:d.get(v.key)}:v);dom.forEach(v=>{if(v.value!==''&&!out.some(o=>o.key===v.key))out.push(v)});return out}
function applyPathVars(url,pathVars,V){const vals=new Map((pathVars||[]).filter(p=>p.value!=='').map(p=>[p.key,p.value]));const i=url.search(/[?#]/),head=i<0?url:url.slice(0,i),tail=i<0?'':url.slice(i);return head.replace(/\/:([A-Za-z_][\w-]*)/g,(m,k)=>vals.has(k)?'/'+rv(vals.get(k),V):m)+tail}

// ---------- folder chain: auth / scripts / collection variables inherited by a request
function chainOf(id){const out=[];const walk=(items,trail)=>{for(const i of items){if(i.id===id){out.push(...trail);return true}if(i.items&&walk(i.items,[...trail,i]))return true}return false};walk(S.collections,[]);return out}
function prepSnap(r){const chain=r.id&&fById(r.id)?chainOf(r.id):[];r._chain=chain.map(f=>({id:f.id,name:f.name,auth:f.auth||null,preScript:f.preScript||'',testScript:f.testScript||''}));r._vars=collVarsOf(chain[0]);return r}
function effectiveAuth(req){const a=req.auth||{};if(a.type&&a.type!=='inherit')return{auth:a,from:null};const ch=req._chain||[];for(let i=ch.length-1;i>=0;i--){const fa=ch[i].auth;if(fa&&fa.type&&fa.type!=='inherit')return{auth:fa,from:ch[i]}}return{auth:{type:'none'},from:null}}
function authSummary(a){if(a.type==='bearer')return`${a.headerName||'Authorization'}: ${a.prefix?a.prefix+' ':''}${a.bearer||''}`;if(a.type==='basic')return`Basic ${a.basicUser||''}:•••`;if(a.type==='apikey')return`${a.akN}: ${a.akV} (${a.akI==='query'?'query':'header'})`;return'No auth'}
function renderInheritInfo(){
    const el=$('aInherit'),id=S.activeId;if(!el)return;
    const snap=id&&fById(id)?prepSnap({id,auth:{type:'inherit'}}):{_chain:[]};
    const{auth,from}=effectiveAuth(snap),top=snap._chain[0];
    el.innerHTML=from
        ?`Uses the auth of <b class="text-ink">${esc(from.name)}</b>: <span class="mono text-cool break-all">${esc(authSummary(auth))}</span> <button class="link-btn ml-1" onclick="openFolderSettings('${from.id}')">Edit</button>`
        :`No auth is set on the parent folders or the collection, so nothing will be sent.${top?` <button class="link-btn ml-1" onclick="openFolderSettings('${top.id}')">Set collection auth</button>`:''}`;
}

// Editors keep their text on setValue; keepEol (below) restores stored CRLF when only line endings differ so viewing never rewrites files.
const keepEol=(orig,val)=>typeof orig==='string'&&orig!==val&&orig.replace(/\r\n?/g,'\n')===val?orig:val;
function formReq(){return{method:$('mSel').value,url:$('urlInp').value,params:getKV('pList'),pathVars:getPathVars(),headers:getKV('hList'),
    body:{type:document.querySelector('[name="bType"]:checked').value,json:Ed.bj.getValue(),raw:Ed.br.getValue(),formData:getFD(),urlEncoded:getKV('ueList')},
    auth:{type:document.querySelector('[name="aType"]:checked').value,
        bearer:$('aTok').value,prefix:$('authPrefix').value,headerName:$('authHeaderName').value,
        basicUser:$('aUser').value,basicPass:$('aPass').value,akN:$('akN').value,akV:$('akV').value,akI:$('akI').value},
    preScript:Ed.pre.getValue(),testScript:Ed.test.getValue(),
    mcpCfg:{method:$('mcpMSel').value,params:Ed.mcpP.getValue(),custom:$('mcpCustM').value}}}
function saveR(silent=false){if(!S.activeId)return;const r=fById(S.activeId);if(!r)return;
    const f=formReq();
    f.body.json=keepEol(r.body?.json,f.body.json);f.body.raw=keepEol(r.body?.raw,f.body.raw);
    f.preScript=keepEol(r.preScript,f.preScript);f.testScript=keepEol(r.testScript,f.testScript);
    f.mcpCfg.params=keepEol(r.mcpCfg?.params,f.mcpCfg.params);
    f.pathVars=mergePathVars(r.pathVars,f.pathVars);
    Object.assign(r,f);
    save();if(!silent){persistNow();toast('Saved','success')}}
// Snapshot of the request being sent, so editing/switching tabs while it runs can't affect it.
const SCRATCH_ID='__unsaved__';
function reqForSend(){saveR(true);const r=S.activeId&&fById(S.activeId);if(r)return prepSnap(JSON.parse(JSON.stringify(r)));return prepSnap({...formReq(),id:SCRATCH_ID,name:'Unsaved request'})}

// ==================== TABS ====================
function renderTabs(){
    const c=$('reqTabs');
    const tabs=(S.openTabs||[]).filter(id=>fById(id));
    if(!tabs.length){c.innerHTML='<div class="hint px-2 py-2">No open tabs. Select or create a request.</div>';return}
    c.innerHTML=tabs.map(id=>{
        const r=fById(id);const m=r.method||'GET',isMcp=m==='MCP'||m==='SSE',act=id===S.activeId;
        return`<div class="req-tab ${act?'active':''}" data-tabid="${id}" tabindex="0" role="button" onclick="switchTab('${id}')" title="${esc(r.name||'Untitled')}">${isMcp?`<span class="mcp-badge flex-shrink-0">${esc(m)}</span>`:`<span class="meth method-${esc(m)}">${esc(m)}</span>`}<span class="truncate">${esc(r.name||'Untitled')}</span><span class="tab-close" title="Close tab" onclick="event.stopPropagation();closeTab('${id}')">${ic('close','ms-sm')}</span></div>`;
    }).join('');
}
function switchTab(id){if(id!==S.activeId)loadR(id)}
function closeTab(id){const idx=(S.openTabs||[]).indexOf(id);if(idx===-1)return;const wasActive=S.activeId===id;if(wasActive)saveR(true);S.openTabs.splice(idx,1);if(wasActive){if(S.openTabs.length){const nextId=S.openTabs[Math.min(idx,S.openTabs.length-1)];S.activeId=null;loadR(nextId)}else{S.activeId=null;resetForm();renderTabs();renderSB();save()}}else{renderTabs();save()}}
function resetForm(){
    $('mSel').value='GET';$('urlInp').value='';updMC();handleMC();
    pvCache=new Map();$('pvList').innerHTML='';syncPathVarRows();
    $('pList').innerHTML='';addP();
    $('hList').innerHTML='';addH();
    document.querySelectorAll('[name="bType"]').forEach(rb=>rb.checked=rb.value==='none');swBT();
    Ed.bj.setValue('');Ed.br.setValue('');$('fdList').innerHTML='';$('ueList').innerHTML='';
    document.querySelectorAll('[name="aType"]').forEach(rb=>rb.checked=rb.value==='none');swAT();
    $('aTok').value='';$('authPrefix').value='Bearer';$('authHeaderName').value='Authorization';updateAuthPrefixPills();updateAuthPreview();
    $('aUser').value='';$('aPass').value='';$('akN').value='';$('akV').value='';$('akI').value='header';
    Ed.pre.setValue('');Ed.test.setValue('');
    $('mcpMSel').value='tools/call';Ed.mcpP.setValue('{}');$('mcpCustM').value='';$('mcpCustDiv').classList.add('hidden');
    updateGHInheritDisplay();syncSendBtn();
}

// ==================== KV UI ====================
function mkKV(k='',v='',en=true){const d=document.createElement('div');d.className='kvr flex items-center gap-2';d.innerHTML=`<input type="checkbox" class="ke" aria-label="Enabled" ${en?'checked':''}><input type="text" class="kk flex-1 inp mono" aria-label="Key" placeholder="Key" value="${esc(k)}"><input type="text" class="kvl flex-1 inp mono" aria-label="Value" placeholder="Value" value="${esc(v)}"><button onclick="this.parentElement.remove()" class="icon-btn danger" title="Remove" aria-label="Remove row">${ic('close')}</button>`;return d}
function addP(k,v,e){$('pList').appendChild(mkKV(k,v,e))}
function addH(k,v,e){$('hList').appendChild(mkKV(k,v,e))}
function addUE(k,v,e){$('ueList').appendChild(mkKV(k,v,e))}
function addFD(k='',v='',t='text',en=true){const d=document.createElement('div');d.className='kvr flex items-center gap-2'+(t==='file'?' fd-file':'');d.innerHTML=`<input type="checkbox" class="ke" aria-label="Enabled" ${en?'checked':''}><select class="ft inp w-24" aria-label="Field type" onchange="onFdType(this)"><option value="text" ${t==='text'?'selected':''}>Text</option><option value="file" ${t==='file'?'selected':''}>File</option></select><input type="text" class="kk flex-1 inp mono" aria-label="Key" placeholder="Key" value="${esc(k)}"><input type="text" class="kvl flex-1 inp mono" aria-label="Value" placeholder="${t==='file'?'File path':'Value'}" value="${esc(v)}"><button onclick="pickFdFile(this)" class="fd-pick icon-btn" title="Browse for a file" aria-label="Browse for a file">${ic('attach_file')}</button><button onclick="this.parentElement.remove()" class="icon-btn danger" title="Remove" aria-label="Remove row">${ic('close')}</button>`;$('fdList').appendChild(d)}
function onFdType(sel){const row=sel.parentElement,isFile=sel.value==='file';row.classList.toggle('fd-file',isFile);row.querySelector('.kvl').placeholder=isFile?'File path':'Value'}
async function pickFdFile(btn){try{const p=await NP.dialog.pickFile();if(p)btn.parentElement.querySelector('.kvl').value=p}catch(e){toast(errMsg(e),'error')}}
function getKV(cid){const p=[];document.querySelectorAll(`#${cid} .kvr`).forEach(r=>{const k=r.querySelector('.kk')?.value||'',v=r.querySelector('.kvl')?.value||'',e=r.querySelector('.ke')?.checked!==false;if(k||v)p.push({key:k,value:v,enabled:e})});return p}
function getFD(){const p=[];document.querySelectorAll('#fdList .kvr').forEach(r=>{const k=r.querySelector('.kk')?.value||'',v=r.querySelector('.kvl')?.value||'',e=r.querySelector('.ke')?.checked!==false,t=r.querySelector('.ft')?.value||'text';if(k||v)p.push({key:k,value:v,enabled:e,type:t})});return p}

// ==================== TAB SWITCHING ====================
function swTab(btn){const t=btn.dataset.t;btn.parentElement.querySelectorAll('button').forEach(b=>b.classList.remove('tab-active'));btn.classList.add('tab-active');document.querySelectorAll('[id^="tp-"]').forEach(t=>t.classList.add('hidden'));$('tp-'+t).classList.remove('hidden');if(t==='headers')updateGHInheritDisplay();setTimeout(()=>Object.values(Ed).forEach(e=>e.refresh()),50)}
function swRT(btn){const t=btn.dataset.r;btn.parentElement.querySelectorAll('button').forEach(b=>b.classList.remove('rtab-active'));btn.classList.add('rtab-active');document.querySelectorAll('[id^="rp-"]').forEach(t=>t.classList.add('hidden'));$('rp-'+t).classList.remove('hidden')}
function swBT(){const t=document.querySelector('[name="bType"]:checked').value;['bNone','bJson','bFD','bUE','bRaw'].forEach(id=>$(id).classList.add('hidden'));$({none:'bNone',json:'bJson','form-data':'bFD','x-www-form-urlencoded':'bUE',raw:'bRaw'}[t]).classList.remove('hidden');setTimeout(()=>{Ed.bj.refresh();Ed.br.refresh()},50)}
function swAT(){const t=document.querySelector('[name="aType"]:checked').value;['aInherit','aNone','aBearer','aBasic','aKey'].forEach(id=>$(id).classList.add('hidden'));$({inherit:'aInherit',none:'aNone',bearer:'aBearer',basic:'aBasic',apikey:'aKey'}[t]).classList.remove('hidden');if(t==='inherit')renderInheritInfo()}
function updMC(){const s=$('mSel'),m=s.value;s.className=s.className.replace(/method-\w+/g,'');s.classList.add('method-'+m)}
function handleMC(){const m=$('mSel').value,mcp=m==='MCP'||m==='SSE';$('mcpCfgBtn').classList.toggle('hidden',!mcp);$('sendT').textContent=m==='SSE'?'Stream':m==='MCP'?'Execute':'Send';
    if(!mcp&&!$('tp-mcpcfg').classList.contains('hidden'))swTab(document.querySelector('[data-t="params"]'))}

// ==================== SCRIPT SANDBOX ====================
// Pre/post scripts run in a sandboxed iframe (opaque origin, no preload API, no network).
const SBX={frame:null,ready:null,pending:new Map(),seq:0};
function sandboxInit(){
    let markReady;SBX.ready=new Promise(r=>markReady=r);
    window.addEventListener('message',ev=>{
        if(!SBX.frame||ev.source!==SBX.frame.contentWindow)return;
        const d=ev.data||{};
        if(d.type==='sandbox-ready'){markReady();return}
        if(d.type==='http'){if(SBX.pending.has(d.runId))scriptHttp(d);return}
        const p=SBX.pending.get(d.runId);if(!p)return;
        SBX.pending.delete(d.runId);clearTimeout(p.timer);
        p.resolve({ops:Array.isArray(d.ops)?d.ops:[],logs:Array.isArray(d.logs)?d.logs.filter(l=>l&&typeof l.m==='string'):[],tests:Array.isArray(d.tests)?d.tests:[],error:d.error?String(d.error):null});
    });
    const f=document.createElement('iframe');f.id='scriptSandbox';f.setAttribute('sandbox','allow-scripts');f.src='sandbox.html';document.body.appendChild(f);SBX.frame=f;
}
async function sandboxRun(script,ctx){
    await SBX.ready;const runId=++SBX.seq;
    return new Promise(resolve=>{
        // Busy scripts are stopped by the sandbox watchdog; this only catches a sandbox that never answers.
        const timer=setTimeout(()=>{SBX.pending.delete(runId);resolve({ops:[],logs:[],tests:[],error:'Script timed out'})},reqTimeoutMs()+setting('scriptTimeoutMs',15000)+10000);
        SBX.pending.set(runId,{resolve,timer});
        SBX.frame.contentWindow.postMessage({runId,script,ctx},'*');
    });
}
/** pm.sendRequest() from a script: performed like any other request (main process), result sent back to the sandbox. */
async function scriptHttp(d){
    let out;
    try{
        const r=d.request||{};
        const resp=await bridgeFetch(normUrl(String(r.url||'').trim()),{method:r.method||'GET',headers:r.headers||{},body:r.body??null});
        const headers=[];resp.headers.forEach((v,k)=>headers.push([k,v]));
        out={res:{code:resp.status,status:resp.statusText,headers,text:await resp.text(),responseTime:resp.durationMs}};
    }catch(e){out={error:errMsg(e)}}
    SBX.frame.contentWindow.postMessage({type:'http-result',runId:d.runId,reqId:d.reqId,...out},'*');
}
function applyOps(env,ops){
    let changed=false;
    ops.forEach(o=>{if(!Array.isArray(o))return;const[op,k,v]=o;if(typeof k!=='string')return;changed=true;
        if(op==='vset'){env.variables[k]=v;S.globals[k]=v}
        else if(op==='vunset'){delete env.variables[k];delete S.globals[k]}
        else if(op==='eset')env.variables[k]=v;
        else if(op==='eunset')delete env.variables[k];
        else if(op==='gset')S.globals[k]=v;
        else if(op==='gunset')delete S.globals[k];
        else changed=false});
    if(changed)save();
}
async function runScript(code,response,req){
    const env=S.environments[S.activeEnv];
    const ctx=JSON.parse(JSON.stringify({env:env.variables,globals:S.globals,collectionVars:req?._vars||{},requestName:req?.name||'',response:response||null,timeoutMs:setting('scriptTimeoutMs',15000)}));
    const r=await sandboxRun(code,ctx);
    applyOps(env,r.ops);
    return r;
}
/** Runs collection -> folder(s) -> request scripts in order (Postman semantics). kind: 'pre' | 'test'. */
async function runChain(req,kind,response,logs,tests){
    const key=kind==='pre'?'preScript':'testScript';
    const list=[...(req._chain||[]).map(f=>({code:f[key],label:f.name})),{code:req[key],label:''}].filter(x=>x.code&&x.code.trim());
    for(const x of list){
        const r=await runScript(x.code,response,req);
        logs.push(...r.logs);if(tests)tests.push(...r.tests);
        if(r.error){const where=x.label?` (${x.label})`:'';logs.push({t:'error',m:(kind==='pre'?'Pre':'Test')+where+': '+r.error});if(tests)tests.push({n:'Script'+where,ok:false,e:r.error})}
    }
}

// ==================== MCP ====================
function mcpTpl(t){const T={init:{m:'initialize',p:JSON.stringify({protocolVersion:"2024-11-05",capabilities:{},clientInfo:{name:"NovaPulse",version:"3.1"}},null,2)},tools:{m:'tools/list',p:'{}'},call:{m:'tools/call',p:JSON.stringify({name:"tool_name",arguments:{}},null,2)},res:{m:'resources/list',p:'{}'},prompts:{m:'prompts/list',p:'{}'},ping:{m:'ping',p:'{}'}};const tpl=T[t];if(!tpl)return;$('mcpMSel').value=tpl.m;Ed.mcpP.setValue(tpl.p);$('mcpCustDiv').classList.toggle('hidden',$('mcpMSel').value!=='custom')}
const mcpPending=new Map();
function mcpWait(id,ms){const key=String(id);let cancel;const promise=new Promise((resolve,reject)=>{const timer=setTimeout(()=>{mcpPending.delete(key);reject(new Error('MCP response timeout'))},ms);mcpPending.set(key,{resolve,reject,timer});cancel=()=>{clearTimeout(timer);mcpPending.delete(key)}});promise.catch(()=>{});return{promise,cancel}}
function mcpRejectAll(msg){mcpPending.forEach(p=>{clearTimeout(p.timer);p.reject(new Error(msg))});mcpPending.clear()}
function parseMcpBody(ct,txt){
    const out=[];
    if(ct.includes('text/event-stream')){
        txt.replace(/\r\n?/g,'\n').split('\n\n').filter(Boolean).forEach(ev=>{let et='message',data='';ev.split('\n').forEach(l=>{if(l.startsWith('event:'))et=l.slice(6).trim();else if(l.startsWith('data:'))data+=l.slice(5).trim()});if(data){let d;try{d=JSON.parse(data)}catch{d=data}out.push({event:et,data:d})}});
    }else if(txt.trim()){let d;try{d=JSON.parse(txt)}catch{d=txt}out.push({event:'message',data:d})}
    return out;
}
// Legacy MCP SSE transport: GET <url> opens a stream whose "endpoint" event tells us where to POST; responses arrive on the stream.
function mcpOpenSse(url,headers){
    return new Promise(resolve=>{
        let settled=false;
        const settle=v=>{if(!settled){settled=true;clearTimeout(t);resolve(v)}};
        const t=setTimeout(()=>settle({streamId:id,endpoint:null}),5000);
        const id=sseStart({url,headers},m=>{
            if(m.type==='event'){
                if(m.event==='endpoint'){let ep=null;try{ep=new URL(m.data.trim(),url).toString()}catch{}settle({streamId:id,endpoint:ep});return}
                let d;try{d=JSON.parse(m.data)}catch{d=m.data}
                const p=d&&typeof d==='object'&&d.id!==undefined?mcpPending.get(String(d.id)):null;
                if(p&&(d.result!==undefined||d.error!==undefined)){mcpPending.delete(String(d.id));clearTimeout(p.timer);p.resolve(d)}
                else{const s=curResp();if(s)addStrm(s,m.event||'message',d)}
            }else if(m.type==='error'||m.type==='end'){
                if(!settled){settle({streamId:null,endpoint:null});return}
                if(S.mcpConn&&S.mcpConn.sseId===id){S.mcpConn.sseId=null;mcpRejectAll('MCP SSE stream closed');toast('MCP SSE stream closed','warning')}
            }
        });
    });
}
async function mcpPost(payload,signal){
    const c=S.mcpConn;
    const hdrs={'Content-Type':'application/json',...(c.ch||{})};
    if(c.sid)hdrs['Mcp-Session-Id']=c.sid;
    if(c.tr!=='sse')hdrs['Accept']='application/json, text/event-stream';
    const waiter=c.sseId&&payload.id!==undefined?mcpWait(payload.id,reqTimeoutMs()):null;
    let resp;
    try{resp=await smartFetch(c.msgUrl,{method:'POST',headers:hdrs,body:JSON.stringify(payload),signal})}catch(e){waiter?.cancel();throw e}
    if(!resp.ok){waiter?.cancel();throw new Error('MCP '+resp.status)}
    const msgs=parseMcpBody(resp.headers.get('content-type')||'',await resp.text());
    const match=msgs.map(m=>m.data).find(d=>d&&typeof d==='object'&&(d.id===payload.id||d.result!==undefined||d.error!==undefined));
    if(match||!waiter){waiter?.cancel();return{resp,data:match||null}}
    return{resp,data:await waiter.promise};
}
async function mcpConnect(){const url=rv($('mcpUrl').value.trim()),tr=document.querySelector('[name="mcpTr"]:checked').value;let ch={};try{const c=Ed.mcpH.getValue().trim();if(c)ch=JSON.parse(c)}catch{return toast('Invalid JSON','error')}
    if(S.mcpConn)mcpDisconnect();
    $('mcpStatus').innerHTML=`<span class="text-muted">${ic('progress_activity','ms-sm animate-spin align-middle')} Connecting</span>`;
    try{
        let msgUrl=tr==='sse'?url.replace(/\/$/,'')+'/message':url,sseId=null;
        if(tr==='sse'){const r=await mcpOpenSse(url,ch);sseId=r.streamId;if(r.endpoint)msgUrl=r.endpoint}
        S.mcpConn={url,tr,msgUrl,ch,sid:null,sseId};
        const init={jsonrpc:'2.0',id:mcpMid++,method:'initialize',params:{protocolVersion:'2024-11-05',capabilities:{},clientInfo:{name:'NovaPulse',version:'3.1'}}};
        const{resp,data}=await mcpPost(init);
        if(data&&data.error)throw new Error(data.error.message||'initialize failed');
        const sid=resp.headers.get('mcp-session-id');
        S.mcpNfo=data?.result?.serverInfo||{};S.mcpCaps=data?.result?.capabilities||{};S.mcpSid=sid;S.mcpConn.sid=sid;
        await mcpPost({jsonrpc:'2.0',method:'notifications/initialized'}).catch(()=>{});
        $('mcpStatus').innerHTML=`<span class="text-ok">${ic('check_circle','ms-sm align-middle')} ${esc(S.mcpNfo.name||url)}</span>`;$('mcpBadge').classList.remove('hidden');$('mcpBadge').classList.add('flex');$('mcpBadgeT').textContent=S.mcpNfo?.name||'MCP';$('mcpSide').classList.remove('hidden');$('mcpInfoEl').textContent=`${S.mcpNfo?.name||'?'} v${S.mcpNfo?.version||'?'}`;await mcpRefresh();toast('Connected!','success')
    }catch(e){if(S.mcpConn?.sseId)sseStop(S.mcpConn.sseId);S.mcpConn=null;$('mcpStatus').innerHTML=`<span class="text-bad">${ic('error','ms-sm align-middle')} ${esc(errMsg(e))}</span>`;toast(errMsg(e),'error')}}
function mcpDisconnect(){if(S.mcpConn?.sseId)sseStop(S.mcpConn.sseId);mcpRejectAll('Disconnected');S.mcpConn=S.mcpSid=S.mcpCaps=S.mcpNfo=null;$('mcpStatus').innerHTML='';$('mcpBadge').classList.add('hidden');$('mcpBadge').classList.remove('flex');$('mcpSide').classList.add('hidden')}
async function mcpRpc(method,params){if(!S.mcpConn)throw new Error('Not connected');const{data}=await mcpPost({jsonrpc:'2.0',id:mcpMid++,method,params});if(!data)return{};if(data.error)throw new Error(data.error.message||JSON.stringify(data.error));return data.result!==undefined?data.result:data}
async function mcpRefresh(){if(!S.mcpConn)return;const cap=$('mcpCapEl');cap.innerHTML='<div class="hint">Loading</div>';let all=[];try{if(S.mcpCaps?.tools)(await mcpRpc('tools/list',{}))?.tools?.forEach(t=>all.push({type:'tool',name:t.name,desc:t.description,data:t}));if(S.mcpCaps?.resources)(await mcpRpc('resources/list',{}))?.resources?.forEach(r=>all.push({type:'resource',name:r.name||r.uri,desc:r.description,data:r}));if(S.mcpCaps?.prompts)(await mcpRpc('prompts/list',{}))?.prompts?.forEach(p=>all.push({type:'prompt',name:p.name,desc:p.description,data:p}))}catch(e){console.error(e)}
    mcpItems=all;
    cap.innerHTML=all.length?all.map((it,i)=>`<div class="mcp-tool-card" tabindex="0" role="button" onclick="openToolIdx(${i})"><div class="flex items-center gap-2"><span class="tag-${esc(it.type)}">${esc(it.type)}</span><span class="text-xs font-medium truncate">${esc(it.name)}</span></div>${it.desc?`<div class="hint mt-1 truncate">${esc(it.desc)}</div>`:''}</div>`).join(''):'<div class="hint">None</div>'}
function openToolIdx(i){if(mcpItems[i])openTool(mcpItems[i])}
function openTool(it){$('toolTitle').textContent=`${it.type}: ${it.name}`;$('toolDesc').textContent=it.desc||'';$('toolResult').classList.add('hidden');const pd=$('toolParams');if(it.type==='tool'&&it.data.inputSchema?.properties){const props=it.data.inputSchema.properties,req=it.data.inputSchema.required||[];pd.innerHTML=Object.entries(props).map(([k,v])=>`<div><label class="lbl">${esc(k)} ${req.includes(k)?'<span class="text-bad">*</span>':''}</label>${Array.isArray(v?.enum)?`<select class="inp mono" data-p="${esc(k)}">${v.enum.map(e=>`<option>${esc(e)}</option>`).join('')}</select>`:`<input type="text" class="inp mono" data-p="${esc(k)}">`}</div>`).join('');pd.dataset.tool=it.name;pd.dataset.tp='tool'}else if(it.type==='resource'){pd.innerHTML=`<div><label class="lbl">URI</label><input type="text" class="inp mono" data-p="uri" value="${esc(it.data.uri||'')}"></div>`;pd.dataset.tp='resource'}else if(it.type==='tool'){pd.innerHTML='<div class="hint">No arguments</div>';pd.dataset.tool=it.name;pd.dataset.tp='tool'}else{const args=Array.isArray(it.data.arguments)?it.data.arguments:[];pd.innerHTML=args.map(a=>`<div><label class="lbl">${esc(a.name)}</label><input type="text" class="inp mono" data-p="${esc(a.name)}"></div>`).join('')||'<div class="hint">No arguments</div>';pd.dataset.tp='prompt';pd.dataset.pn=it.name}openM('toolModal')}
async function execTool(){const pd=$('toolParams'),tp=pd.dataset.tp;try{let res;if(tp==='tool'){const a={};pd.querySelectorAll('[data-p]').forEach(el=>{const v=el.value.trim();if(v)a[el.dataset.p]=isNaN(v)?v:+v});res=await mcpRpc('tools/call',{name:pd.dataset.tool,arguments:a})}else if(tp==='resource')res=await mcpRpc('resources/read',{uri:pd.querySelector('[data-p="uri"]').value});else{const a={};pd.querySelectorAll('[data-p]').forEach(el=>{if(el.value.trim())a[el.dataset.p]=el.value.trim()});res=await mcpRpc('prompts/get',{name:pd.dataset.pn,arguments:a})}$('toolResult').classList.remove('hidden');$('toolResultBody').innerHTML=jsonPre(res)}catch(e){$('toolResult').classList.remove('hidden');$('toolResultBody').innerHTML=`<span class="text-bad">${esc(errMsg(e))}</span>`}}
function saveToolAsReq(){const pd=$('toolParams'),tp=pd.dataset.tp;let method='tools/call',params={};if(tp==='tool'){const a={};pd.querySelectorAll('[data-p]').forEach(el=>{if(el.value.trim())a[el.dataset.p]=el.value.trim()});params={name:pd.dataset.tool,arguments:a}}else if(tp==='resource'){method='resources/read';params={uri:pd.querySelector('[data-p="uri"]').value}}else{method='prompts/get';const a={};pd.querySelectorAll('[data-p]').forEach(el=>{if(el.value.trim())a[el.dataset.p]=el.value.trim()});params={name:pd.dataset.pn,arguments:a}}const r=newR('MCP',$('toolTitle').textContent);r.url=S.mcpConn?.url||'http://localhost:3000';r.body.type='json';r.mcpCfg={method,params:JSON.stringify(params,null,2),custom:''};if(S.collections.length)S.collections[0].items.push(r);save();renderSB();loadR(r.id);closeM('toolModal')}

// ==================== APPLY AUTH TO HEADERS ====================
function applyAuth(hdrs,a,V){
    a=a||{};
    if(a.type==='bearer'){
        const prefix=rv(a.prefix??'Bearer',V);
        const token=rv(a.bearer||'',V);
        const headerName=rv(a.headerName||'',V)||'Authorization';
        const val=prefix?(prefix+' '+token):token;
        if(token){hdrDel(hdrs,headerName);hdrs[headerName]=val}
    }
    else if(a.type==='basic'){
        const user=rv(a.basicUser||'',V),pass=rv(a.basicPass||'',V);
        // UTF-8 safe base64 (btoa alone throws on non-Latin-1 characters)
        if(user){hdrDel(hdrs,'Authorization');hdrs['Authorization']='Basic '+btoa(String.fromCharCode(...new TextEncoder().encode(user+':'+pass)))}
    }
    else if(a.type==='apikey'){
        const kn=rv(a.akN||'',V),kv=rv(a.akV||'',V);
        if(kn&&kv&&a.akI!=='query'){hdrDel(hdrs,kn);hdrs[kn]=kv}
    }
}
// Adds a scheme when missing: http:// for local hosts (the common case here), https:// otherwise.
function normUrl(u){if(/^https?:\/\//i.test(u))return u;return(/^(localhost|127\.|0\.0\.0\.0|\[::1\])/i.test(u)?'http://':'https://')+u}
function withQuery(url,req,auth,V){
    const params=(req.params||[]).filter(p=>p.enabled&&p.key);
    const a=auth||{};
    const kn=a.type==='apikey'&&a.akI==='query'?rv(a.akN||'',V):'';
    if(!params.length&&!kn)return url;
    const u=new URL(url);
    params.forEach(p=>u.searchParams.append(rv(p.key,V),rv(p.value,V)));
    if(kn)u.searchParams.append(kn,rv(a.akV||'',V));
    return u.toString();
}
/** Everything a request sends, resolved (variables, path variables, global headers, inherited auth) - used by send and "Copy as cURL". */
function resolveTarget(req,V){
    const{auth}=effectiveAuth(req);
    const url=withQuery(normUrl(applyPathVars(rv((req.url||'').trim(),V),req.pathVars,V)),req,auth,V);
    const headers=buildHeaders(req.headers,V);applyAuth(headers,auth,V);
    return{url,headers,auth};
}

// ==================== RESPONSE TABS (one per request; several can be in flight at once) ====================
const RESP=new Map();let respOrder=[],activeRespId=null;
const curResp=()=>RESP.get(activeRespId)||null;
const reqTimeoutMs=()=>apiInfo?.requestTimeoutMs||30*60*1000;
const fmtDur=ms=>ms<60000?`${ms}ms`:`${Math.floor(ms/60000)}m ${String(Math.floor(ms/1000)%60).padStart(2,'0')}s`;
const ERR_STAT={text:'Error',color:'text-bad',short:'ERR'};
function respFor(req){
    let s=RESP.get(req.id);
    if(!s){
        // Keep memory bounded: close the oldest finished tabs beyond the configured limit.
        const max=setting('maxResponseTabs',20);
        while(respOrder.length>=max){const victim=respOrder.find(id=>!RESP.get(id)?.loading&&id!==activeRespId);if(!victim)break;closeRespTab(victim)}
        const bodyEl=document.createElement('pre');bodyEl.className='mono whitespace-pre-wrap';
        const strmEl=document.createElement('div');strmEl.className='space-y-2 mono';
        s={id:req.id,bodyEl,strmEl,stat:{text:'',color:''},headers:[],tests:[],logs:[]};RESP.set(req.id,s);respOrder.push(req.id);
    }
    s.name=req.name||'Untitled';s.method=req.method||'GET';
    return s;
}
function abortResp(s){if(s.sseId){sseStop(s.sseId);s.sseId=null}if(s.ac){s.ac.abort();s.ac=null}}
function beginResp(req){
    const s=respFor(req);
    abortResp(s);disposeModel(s);
    Object.assign(s,{loading:true,startedAt:Date.now(),stat:{text:'',color:''},time:'',size:'',headers:[],tests:[],logs:[],raw:'',blob:null,filename:'',savedPath:'',events:0,
        stream:s.method==='MCP'||s.method==='SSE',ac:new AbortController(),sseId:null});
    s.bodyEl.innerHTML=`<span class="text-muted">${ic('progress_activity','ms-sm animate-spin align-middle')} Waiting for response</span>`;
    if(s.stream)s.strmEl.innerHTML='';
    activeRespId=s.id;renderResp();
    return s;
}
// `ac` identifies the run: a stopped/closed/re-sent request has a different (or null) s.ac, so a late finish is ignored.
function endResp(s,ac){if(s.ac!==ac)return;s.loading=false;s.ac=null;saveResponsesSoon();if(RESP.get(s.id)!==s)return;if(activeRespId===s.id)renderResp();else{renderRespTabs();syncSendBtn()}}
function setRespStatus(s,resp,dur,size){s.stat={text:`${resp.status} ${resp.statusText}`,color:resp.ok?'text-ok':'text-bad',short:String(resp.status)};s.time=fmtDur(dur);s.size=size?fmtB(size):''}
function setRespError(s,e,t0){s.stat=ERR_STAT;s.time=fmtDur(Math.round(performance.now()-t0));s.size='';s.bodyEl.innerHTML=`<span class="text-bad font-medium">${esc(errMsg(e))}</span>\n\n<span class="text-muted">Check that the server is running and the URL is correct.</span>`;s.logs.push({t:'error',m:errMsg(e)})}
function switchRespTab(id){if(RESP.has(id)){activeRespId=id;renderResp()}}
function closeRespTab(id){const s=RESP.get(id);if(!s)return;abortResp(s);disposeModel(s);s.loading=false;RESP.delete(id);const idx=respOrder.indexOf(id);respOrder.splice(idx,1);if(activeRespId===id)activeRespId=respOrder[Math.min(idx,respOrder.length-1)]??null;renderResp();saveResponsesSoon()}
function renderRespTabs(){
    const c=$('respTabs');
    if(!respOrder.length){c.innerHTML='<div class="hint px-2 py-2">No responses yet. Send a request.</div>';return}
    c.innerHTML=respOrder.map(id=>{
        const s=RESP.get(id),name=fById(id)?.name||s.name,m=s.method,isMcp=m==='MCP'||m==='SSE',act=id===activeRespId;
        const ind=s.loading?ic('progress_activity','ms-sm animate-spin text-cool'):s.stat.text?`<span class="resp-code ${s.stat.color}">${esc(s.stat.short||s.stat.text)}</span>`:'';
        return`<div class="req-tab ${act?'active':''}" data-respid="${id}" tabindex="0" role="button" onclick="switchRespTab('${id}')" title="${esc(name)}${s.stat.text?' — '+esc(s.stat.text):''}">${isMcp?`<span class="mcp-badge flex-shrink-0">${esc(m)}</span>`:`<span class="meth method-${esc(m)}">${esc(m)}</span>`}<span class="truncate">${esc(name)}</span>${ind}<span class="tab-close" title="Close response" onclick="event.stopPropagation();closeRespTab('${id}')">${ic('close','ms-sm')}</span></div>`;
    }).join('');
    c.querySelector('.req-tab.active')?.scrollIntoView({block:'nearest',inline:'nearest'});
}
function paintRespStatus(s){
    const st=s?.stat||{};
    const wait=!!s&&s.loading&&!s.time;
    $('rStat').textContent=st.text||'';$('rStat').className=`reading-stat mono ${st.color||''}${wait&&!st.text?' pending':''}`;
    $('rTime').textContent=!s?'':wait?fmtDur(Date.now()-s.startedAt):s.time||'';
    $('rSize').textContent=s?.size||'';
    $('rSize').classList.toggle('pending',wait&&!s.size);
}
function renderResp(){
    renderRespTabs();
    const s=curResp();
    $('rPlc').classList.toggle('hidden',!!s);
    $('rBodyHost').replaceChildren(...(s?[s.bodyEl]:[]));
    $('rp-rBody').classList.toggle('rv-fill',!!s?.model);
    if(s?.model)mountViewer(s);
    $('strmHost').replaceChildren(...(s?[s.strmEl]:[]));
    paintRespStatus(s);
    $('rHdrTb').innerHTML=(s?.headers||[]).map(([k,v])=>`<tr class="rule-b"><td class="py-1 pr-4 mono text-cool">${esc(k)}</td><td class="py-1 mono">${esc(v)}</td></tr>`).join('');
    renderTests(s?.tests||[]);renderCon(s?.logs||[]);
    $('streamBtn').classList.toggle('hidden',!s?.stream);
    if(!s?.stream&&!$('rp-rStream').classList.contains('hidden'))swRT(document.querySelector('[data-r="rBody"]'));
    syncSendBtn();
    // Re-apply the response search when another response is shown or this one finished.
    const sig=s?`${s.id}:${s.startedAt||0}:${!!s.loading}`:'';
    if(sig!==filterSig){filterSig=sig;if($('rFilter').value.trim()||filterState.on)applyRespFilter()}
}
// Send/Stop reflect the request currently open in the editor.
function syncSendBtn(){const busy=!!RESP.get(S.activeId||SCRATCH_ID)?.loading;$('sendBtn').disabled=busy;$('sendSp').classList.toggle('hidden',!busy);$('stopBtn').classList.toggle('hidden',!busy)}

// ==================== SEND REQUEST ====================
async function sendReq(over){
    const req=over&&over.id?over:reqForSend();
    if(RESP.get(req.id)?.loading)return;
    const method=req.method||'GET';
    if(method==='MCP')return sendMcp(req);if(method==='SSE')return startSSE(req);
    if(!(req.url||'').trim()){toast('Enter URL','warning');return}
    const s=beginResp(req),ac=s.ac,logs=s.logs;const t0=performance.now();let sentUrl='';
    try{
        await runChain(req,'pre',null,logs);
        // Build URL + headers: variables, path variables, global + request headers, then (inherited) auth
        const V=varsFor(req);
        const{url,headers:hdrs}=resolveTarget(req,V);sentUrl=url;

        let body=null;const B=req.body||{},bt=B.type||'none';
        if(method!=='GET'&&method!=='HEAD'){
            if(bt==='json'){body=rv(B.json||'',V);if(!hdrHas(hdrs,'Content-Type'))hdrs['Content-Type']='application/json'}
            else if(bt==='form-data'){body={kind:'formdata',parts:(B.formData||[]).filter(f=>f.enabled&&f.key).map(f=>({key:rv(f.key,V),value:rv(f.value,V),type:f.type==='file'?'file':'text'}))};hdrDel(hdrs,'Content-Type')}
            else if(bt==='x-www-form-urlencoded'){const up=new URLSearchParams();(B.urlEncoded||[]).filter(f=>f.enabled&&f.key).forEach(f=>up.append(rv(f.key,V),rv(f.value,V)));body=up.toString();if(!hdrHas(hdrs,'Content-Type'))hdrs['Content-Type']='application/x-www-form-urlencoded'}
            else if(bt==='raw')body=rv(B.raw||'',V);
        }
        const resp=await smartFetch(url,{method,headers:hdrs,body,signal:ac.signal});
        const dur=resp.durationMs??Math.round(performance.now()-t0);
        const ct=resp.headers.get('content-type')||'',cd=resp.headers.get('content-disposition')||'';
        const binary=isBinaryResp(ct,cd);
        if(binary){
            const blob=await resp.blob(),filename=guessFilename(cd,ct);
            setRespStatus(s,resp,dur,blob.size);
            let saved='';
            if(resp.ok){try{saved=await dlBlob(blob,filename)}catch(e){logs.push({t:'error',m:'Download: '+errMsg(e)})}}
            renderBinaryResp(s,blob,filename,ct,saved);
        }else{
            const text=await resp.text();
            setRespStatus(s,resp,dur,new Blob([text]).size);
            renderTextBody(s,text);
        }
        const respHdrs={};resp.headers.forEach((v,k)=>{respHdrs[k]=v;s.headers.push([k,v])});
        s.tests=[];await runChain(req,'test',{code:resp.status,status:resp.statusText,headers:respHdrs,responseTime:dur,text:s.raw},logs,s.tests);
        save();toast(`${s.name}: ${resp.status} ${resp.statusText} (${s.time})${binary&&resp.ok?' - file downloaded':''}`,resp.ok?'success':'warning');
    }catch(e){if(e.name==='AbortError')return;setRespError(s,e,t0);toast(`${s.name}: ${errMsg(e)}`,'error')}finally{endResp(s,ac);addHistory(req,s,sentUrl)}}

async function sendMcp(req){if(!(req.url||'').trim())return toast('Enter URL','warning');
    const ridInput=$('mcpRId').value;
    const s=beginResp(req),ac=s.ac,logs=s.logs;const t0=performance.now();let waiter=null,sentUrl='';
    try{
        await runChain(req,'pre',null,logs);
        const V=varsFor(req);
        const url=normUrl(applyPathVars(rv(req.url.trim(),V),req.pathVars,V));
        const mc=req.mcpCfg||{};const mcpM=mc.method==='custom'?mc.custom:mc.method;
        let params;try{params=JSON.parse(rv(mc.params||'{}',V))}catch{throw new Error('Invalid JSON in MCP params')}
        const reqId=+ridInput||mcpMid++;const payload={jsonrpc:'2.0',id:reqId,method:mcpM,params};addStrm(s,'request',payload);
        let ep=url,xH=buildHeaders(req.headers,V);applyAuth(xH,effectiveAuth(req).auth,V);if(S.mcpConn){ep=S.mcpConn.msgUrl;Object.assign(xH,S.mcpConn.ch||{});if(S.mcpConn.sid)xH['Mcp-Session-Id']=S.mcpConn.sid}hdrDel(xH,'Content-Type');hdrDel(xH,'Accept');xH['Content-Type']='application/json';xH['Accept']='application/json, text/event-stream';
        sentUrl=ep;
        if(S.mcpConn?.sseId)waiter=mcpWait(reqId,reqTimeoutMs());
        const resp=await smartFetch(ep,{method:'POST',headers:xH,body:JSON.stringify(payload),signal:ac.signal});
        const dur=resp.durationMs??Math.round(performance.now()-t0),ct=resp.headers.get('content-type')||'';
        const txt=await resp.text();let rD;const isSse=ct.includes('text/event-stream');
        parseMcpBody(ct,txt).forEach(m=>{const d=m.data;if(isSse)addStrm(s,m.event,d);if(d&&typeof d==='object'&&(d.id===reqId||d.result||d.error))rD=d});
        if(!rD&&waiter&&resp.ok)rD=await waiter.promise.catch(e=>({error:{message:e.message}}));
        else waiter?.cancel();
        if(rD)addStrm(s,'response',rD);
        setRespStatus(s,resp,dur,new Blob([txt]).size);renderTextBody(s,JSON.stringify(rD||{},null,2));
        const respHdrs={};resp.headers.forEach((v,k)=>{respHdrs[k]=v;s.headers.push([k,v])});
        s.tests=[];await runChain(req,'test',{code:resp.status,status:resp.statusText,headers:respHdrs,responseTime:dur,text:JSON.stringify(rD||{})},logs,s.tests);
        save();
    }catch(e){waiter?.cancel();if(e.name==='AbortError')return;addStrm(s,'error',{error:errMsg(e)});setRespError(s,e,t0);toast(`${s.name}: ${errMsg(e)}`,'error')}finally{endResp(s,ac);addHistory(req,s,sentUrl)}}

function startSSE(req){
    if(!(req.url||'').trim())return;
    const V=varsFor(req);let target;
    try{target=resolveTarget(req,V)}catch(e){return toast(errMsg(e),'error')}
    const{url,headers:hdrs}=target;
    const s=beginResp(req);s.ac=null;
    s.bodyEl.textContent='SSE active...';s.stat={text:'STREAMING',color:'text-ok',short:'LIVE'};
    addHistory(req,{stat:{short:'SSE',text:'SSE stream'},time:''},url);
    const t0=Date.now();
    const id=sseStart({url,headers:hdrs},m=>{
        if(s.sseId!==id)return; // stopped, closed or restarted
        if(m.type==='open'){
            s.headers=m.headers||[];
            if(!m.ok)s.stat={text:`${m.status} ${m.statusText||''}`.trim(),color:'text-bad',short:String(m.status)};
        }else if(m.type==='event'){
            s.events++;let d;try{d=JSON.parse(m.data)}catch{d=m.data}addStrm(s,m.event||'message',d);s.time=s.events+' events';
            if(activeRespId===s.id)paintRespStatus(s);
            return;
        }else if(m.type==='error'){
            addStrm(s,'error',{error:m.message,...(m.body?{body:m.body}:{})});
            s.sseId=null;s.loading=false;s.stat=ERR_STAT;s.bodyEl.textContent=m.message||'Stream error';toast(`${s.name}: ${m.message||'Stream error'}`,'error');saveResponsesSoon();
        }else if(m.type==='end'){
            s.sseId=null;s.loading=false;s.stat={text:'ENDED',color:'text-muted'};s.bodyEl.textContent=`Stream ended after ${s.events} events (${fmtDur(Date.now()-t0)})`;saveResponsesSoon();
        }
        if(RESP.get(s.id)!==s)return;
        if(activeRespId===s.id)renderResp();else{renderRespTabs();syncSendBtn()}
    });
    s.sseId=id;
    const stBtn=document.querySelector('[data-r="rStream"]');if(stBtn&&activeRespId===s.id)swRT(stBtn);
    renderResp();
}
function stopResp(s){
    if(!s||!s.loading)return;
    abortResp(s);s.loading=false;s.stat={text:'STOPPED',color:'text-accent'};
    if(s.method==='SSE')s.bodyEl.textContent=`Stream stopped after ${s.events||0} events`;
    else{s.time=fmtDur(Date.now()-s.startedAt);if(!s.raw&&!s.blob)s.bodyEl.innerHTML='<span class="text-accent">Request stopped.</span>'}
    saveResponsesSoon();
    if(activeRespId===s.id)renderResp();else{renderRespTabs();syncSendBtn()}
}
function stopReq(){stopResp(RESP.get(S.activeId||SCRATCH_ID))}

// ==================== HELPERS ====================
function addStrm(s,type,data){const icons={request:'call_made',response:'call_received',message:'chat',error:'error'};s.strmEl.insertAdjacentHTML('beforeend',`<div class="mcp-stream-entry strm-${esc(type)} pl-3 py-2"><div class="flex items-center gap-2 mb-1">${ic(icons[type]||'circle','ms-sm text-muted')}<span class="sub">${esc(type)}</span><span class="hint mono">${new Date().toLocaleTimeString()}</span></div><div class="text-xs max-h-60 overflow-auto">${data!==null&&typeof data==='object'?jsonPre(data):`<pre class="whitespace-pre-wrap">${esc(String(data))}</pre>`}</div></div>`)}
function clearStrm(){const s=curResp();if(s)s.strmEl.innerHTML=''}
function clearCons(){const s=curResp();if(s)s.logs=[];$('consEl').innerHTML=''}
function renderTests(r){const el=$('rTestEl');if(!r.length){el.innerHTML='<div class="empty">No tests ran for this response.</div>';return}const p=r.filter(t=>t.ok).length;el.innerHTML=`<div class="mb-3 flex gap-4 mono"><span class="text-ok flex items-center gap-1">${ic('check','ms-sm')}${p} passed</span><span class="text-bad flex items-center gap-1">${ic('close','ms-sm')}${r.length-p} failed</span></div>${r.map(t=>`<div class="test-row ${t.ok?'test-pass':'test-fail'}">${ic(t.ok?'check_circle':'cancel',t.ok?'ms-sm text-ok':'ms-sm text-bad')}<span>${esc(t.n)}</span>${t.e?` <span class="text-bad text-xs ml-2">${esc(t.e)}</span>`:''}</div>`).join('')}`}
function renderCon(logs){const el=$('consEl');if(!logs.length){el.innerHTML='<div class="empty">No console output.</div>';return}const c={log:'text-ink',error:'text-bad',warn:'text-accent',info:'text-cool'};const i={error:'error',warn:'warning'};el.innerHTML=logs.map(l=>`<div class="${c[l.t]||c.log} whitespace-pre-wrap flex gap-2">${ic(i[l.t]||'chevron_right','ms-sm mt-1')}<span>${esc(l.m)}</span></div>`).join('')}
function copyR(){const s=curResp();if(!s)return;if(s.blob)return reDownload();NP.clipboard.writeText(s.raw||s.bodyEl.textContent).then(()=>toast('Copied','success'))}
function prettyR(){const s=curResp();if(!s?.model||s.model.getLanguageId()!=='json')return toast('Not JSON','warning');if(RV.cur!==s)mountViewer(s);s.folded=!s.folded;RV.ed.getAction(s.folded?'editor.foldLevel2':'editor.unfoldAll').run()}

// ==================== IMPORT/EXPORT ====================
function handleImpFile(e){const f=e.target.files[0];if(!f)return;const r=new FileReader();r.onload=async ev=>{try{await impJson(ev.target.result);closeM('importModal')}catch(err){toast(errMsg(err),'error')}};r.readAsText(f);e.target.value=''}
async function impFromText(){const t=Ed.imp.getValue().trim();if(!t)return toast('Paste JSON','warning');try{await impJson(t);closeM('importModal');Ed.imp.setValue('')}catch(e){toast(errMsg(e),'error')}}
function idsOf(item,out=[]){out.push(item.id);(item.items||[]).forEach(c=>idsOf(c,out));return out}
async function impJson(s){
    const d=await NP.collections.convert(s);
    if(d.kind==='curl'){newFromCurl(d.request);return}
    if(d.kind==='environment'){applyEnvImport(d);return}
    if(d.kind==='postman'){
        const c=d.collection;reId(c);S.collections.push(c);
        Object.entries(d.variables||{}).forEach(([k,v])=>S.globals[k]=v);
        toast(`Imported "${c.name}"`,'success');
    }else{
        let added=0,skipped=0;
        d.collections.forEach(c=>{
            if(fById(c.id)){skipped++;return} // already present (e.g. the same collection already loaded from the API folder)
            if(idsOf(c).some(id=>fById(id)))reId(c);
            S.collections.push(c);added++;
        });
        d.environments.forEach(e=>{const ex=S.environments.find(x=>x.name===e.name);if(ex)Object.assign(ex.variables,e.variables);else S.environments.push(e)});
        Object.assign(S.globals,d.globals||{});
        d.globalHeaders.forEach(h=>{if(!S.globalHeaders.some(x=>x.key===h.key&&x.value===h.value))S.globalHeaders.push(h)});
        toast(`Imported ${added} collection(s)${skipped?`, skipped ${skipped} already present`:''}`,'success');
    }
    save();renderSB();updEnvSel();updateGHBadge();updateGHInheritDisplay();
}
async function exportColl(){saveR(true);const c=(S.activeId&&topLevelOf(S.activeId))||S.collections[0];if(!c)return;try{const p=await NP.collections.exportOne(c,S.globals);if(p)toast('Exported','success')}catch(e){toast(errMsg(e),'error')}}
async function saveDisk(){saveR(true);try{await persistNow();const dir=await NP.collections.exportToDir(S.collections);if(dir)toast('Saved!','success')}catch(e){toast(errMsg(e),'error')}}

// ==================== API DETAILS FOLDER ====================
function renderApiDirStatus(){
    const files=S.collections.map(c=>c._file).filter(Boolean);
    let h=`<div>${files.length} collection file(s): <span class="mono text-ink-2">${files.map(esc).join(', ')||'none'}</span></div>`;
    if(lastLoad.errors?.length)h+=lastLoad.errors.map(e=>`<div class="text-accent flex items-start gap-1">${ic('warning','ms-sm mt-1')}<span>${esc(e.file)}: ${esc(e.message)} (left untouched)</span></div>`).join('');
    $('apiDirStatus').innerHTML=h;
}
async function openApiDirModal(){try{apiInfo=await NP.app.info()}catch{}$('apiDirPath').textContent=lastLoad.dir||apiInfo?.apiDetailsDir||'';$('cfgPath').textContent=apiInfo?.configPath||'';renderApiDirStatus();openM('apiDirModal')}
async function chooseApiDir(){
    if(S.activeId)saveR(true);await persistNow();
    try{
        const r=await NP.config.chooseApiDir();if(!r)return;
        apiInfo=r.info;applyLoadResult(r.load,{reset:true});colsReady=true;save();
        $('apiDirPath').textContent=r.load.dir;$('cfgPath').textContent=apiInfo.configPath;renderApiDirStatus();
        toast('API folder changed','success');
    }catch(e){toast(errMsg(e),'error')}
}
function openApiDir(){NP.config.openApiDir().catch(e=>toast(errMsg(e),'error'))}
function showConfigFile(){NP.config.showConfigFile()}
async function reloadFromDisk(){if(S.activeId)saveR(true);await persistNow();try{const r=await NP.collections.load();applyLoadResult(r,{reset:true});colsReady=true;renderApiDirStatus();toast('Reloaded from disk','success')}catch(e){toast(errMsg(e),'error')}}

/** Installs collections loaded from the API folder into the UI (startup, folder switch, external file changes). */
function applyLoadResult(res,opts={}){
    const prevErrFiles=lastLoad.errors.map(e=>e.file).join('|');
    lastLoad={dir:res.dir||'',errors:res.errors||[]};
    // Preserve the live UI ordering/collapse state when reloading; fall back to the persisted state at startup.
    const live=S.collections.length>0;
    const order=new Map((live?S.collections.map(c=>c.id):S.collectionOrder||[]).map((id,i)=>[id,i]));
    const rank=c=>order.has(c.id)?order.get(c.id):Number.MAX_SAFE_INTEGER;
    const cols=(res.collections||[]).slice().sort((a,b)=>rank(a)-rank(b));
    const collapsed=new Set(live?collectCollapsed():S.collapsed||[]);
    const walk=items=>items.forEach(i=>{if(i.items){i._c=collapsed.has(i.id);walk(i.items)}});walk(cols);
    const prevActive=S.activeId;
    let activeChanged=!!opts.reset;
    if(!activeChanged&&opts.changedFiles&&prevActive){const old=topLevelOf(prevActive);activeChanged=!old||!old._file||opts.changedFiles.includes(old._file)}
    S.collections=cols;
    let created=false;
    if(!S.collections.length){S.collections=[{id:gid(),name:'My Workspace',items:[]}];created=true}
    S.openTabs=(S.openTabs||[]).filter(id=>fById(id));
    if(prevActive&&!fById(prevActive)){S.activeId=null;if(S.openTabs.length)loadR(S.openTabs[S.openTabs.length-1]);else resetForm()}
    else if(prevActive&&activeChanged){S.activeId=null;loadR(prevActive)}
    renderSB();renderTabs();
    // Warn once per set of unreadable files (external-change reloads would otherwise repeat it).
    if(res.errors?.length&&(opts.reset||!opts.changedFiles||prevErrFiles!==res.errors.map(e=>e.file).join('|')))toast(`${res.errors.length} file(s) in the API folder could not be read: ${res.errors.map(e=>e.file).join(', ')}`,'warning');
    if(created)save();
}

// ==================== HISTORY ====================
let HIST=[],histTimer=null,sbView='collections';
function addHistory(req,s,url){
    const lim=setting('historyLimit',200);if(!lim||!req)return;
    const snap=JSON.parse(JSON.stringify(req));delete snap._chain;delete snap._vars;delete snap._pm;
    HIST.unshift({id:gid(),ts:Date.now(),reqId:fById(req.id)?req.id:null,name:req.name||'Untitled',method:req.method||'GET',url:url||req.url||'',status:s.stat?.short||s.stat?.text||'',time:s.time||'',req:snap});
    if(HIST.length>lim)HIST.length=lim;
    saveHistorySoon();if(sbView==='history')renderHistory();
}
function saveHistorySoon(){clearTimeout(histTimer);histTimer=setTimeout(saveHistoryNow,1000)}
function saveHistoryNow(){clearTimeout(histTimer);histTimer=null;return NP.data.save('history',HIST).catch(e=>console.error(e))}
function setSbView(v){
    sbView=v;
    $('sbTabCols').classList.toggle('sb-tab-active',v==='collections');$('sbTabHist').classList.toggle('sb-tab-active',v==='history');
    $('sb').classList.toggle('hidden',v!=='collections');$('histPanel').classList.toggle('hidden',v!=='history');
    $('sbAddBtns').classList.toggle('hidden',v!=='collections');$('histBar').classList.toggle('hidden',v!=='history');
    if(v==='history')renderHistory();
}
const histStatusClass=st=>/^[23]\d\d$/.test(st)?'text-ok':/^([45]\d\d|ERR)$/.test(st)?'text-bad':st==='STOPPED'?'text-accent':'text-muted';
function relTime(ts){const d=Date.now()-ts;if(d<60000)return'just now';if(d<3600000)return Math.floor(d/60000)+'m ago';if(d<86400000)return Math.floor(d/3600000)+'h ago';return new Date(ts).toLocaleDateString()}
function renderHistory(){
    const q=$('searchInp').value.toLowerCase();
    const list=HIST.filter(h=>!q||String(h.name).toLowerCase().includes(q)||String(h.url).toLowerCase().includes(q));
    $('histCount').textContent=`${HIST.length} entr${HIST.length===1?'y':'ies'}`;
    $('histPanel').innerHTML=list.length?list.map(h=>{
        const m=String(h.method||'GET'),isMcp=m==='MCP'||m==='SSE';
        return`<div class="hist-item sidebar-item" tabindex="0" role="button" onclick="openHist('${h.id}')" title="${esc(h.url)}&#10;${esc(new Date(h.ts).toLocaleString())}${h.time?', '+esc(h.time):''}">${isMcp?`<span class="mcp-badge flex-shrink-0">${esc(m)}</span>`:`<span class="meth method-${esc(m)} w-12">${esc(m)}</span>`}<div class="flex-1 min-w-0"><div class="truncate">${esc(h.name)}</div><div class="truncate hint mono">${esc(h.url)}</div></div><div class="text-right flex-shrink-0"><div class="mono text-xs font-medium ${histStatusClass(String(h.status))}">${esc(h.status)}</div><div class="hint">${esc(relTime(h.ts))}</div></div><div class="hist-actions flex-shrink-0 flex-col"><button onclick="event.stopPropagation();resendHist('${h.id}')" title="Send again" aria-label="Send again">${ic('refresh','ms-sm')}</button><button onclick="event.stopPropagation();restoreHist('${h.id}')" title="Save a copy as a new request" aria-label="Save a copy as a new request">${ic('content_copy','ms-sm')}</button><button onclick="event.stopPropagation();rmHist('${h.id}')" title="Remove from history" aria-label="Remove from history">${ic('close','ms-sm')}</button></div></div>`;
    }).join(''):'<div class="empty">No history yet. Sent requests appear here.</div>';
}
const histById=id=>HIST.find(h=>h.id===id);
function openHist(id){const h=histById(id);if(!h)return;if(h.reqId&&fById(h.reqId)){loadR(h.reqId);toast('Opened the saved request (it may have changed since)','info')}else restoreHist(id)}
function resendHist(id){const h=histById(id);if(!h)return;const r=JSON.parse(JSON.stringify(h.req));r.id=h.reqId&&fById(h.reqId)?h.reqId:'hist_'+h.id;r.name=h.name;sendReq(prepSnap(r))}
function restoreHist(id){
    const h=histById(id);if(!h)return;
    const r=JSON.parse(JSON.stringify(h.req));r.id=gid();r.name=h.name+' (from history)';delete r._pm;
    const loc=h.reqId&&fParent(h.reqId),target=loc?loc.p:S.collections[0];if(!target)return;
    target.items.push(r);target._c=false;save();renderSB();loadR(r.id);toast('Saved a copy from history','success');
}
function rmHist(id){HIST=HIST.filter(h=>h.id!==id);saveHistorySoon();renderHistory()}
async function clearHistory(){if(!HIST.length)return;if(!await uiConfirm('Clear the whole request history?',{okText:'Clear',danger:true}))return;HIST=[];saveHistoryNow();renderHistory()}

// ==================== RESTORE RESPONSE TABS AFTER RESTART ====================
const RESTORE_MAX_CHARS=1_000_000,RESTORE_TOTAL_CHARS=20_000_000;
let respSaveTimer=null;
function saveResponsesSoon(){clearTimeout(respSaveTimer);respSaveTimer=setTimeout(saveResponsesNow,1000)}
function saveResponsesNow(){
    clearTimeout(respSaveTimer);respSaveTimer=null;
    if(!stateLoaded)return Promise.resolve();
    if(!setting('restoreResponses',true))return NP.data.save('responses',null).catch(()=>{});
    let budget=RESTORE_TOTAL_CHARS;
    const list=respOrder.map(id=>RESP.get(id)).filter(s=>s&&!s.loading&&s.stat?.text).map(s=>{
        const keep=!!s.raw&&s.raw.length<=RESTORE_MAX_CHARS&&s.raw.length<=budget;if(keep)budget-=s.raw.length;
        return{id:s.id,name:s.name,method:s.method,stat:s.stat,time:s.time,size:s.size,headers:s.headers,tests:s.tests,logs:(s.logs||[]).slice(-200),
            raw:keep?s.raw:'',rawDropped:!!s.raw&&!keep,binary:s.blob?{filename:s.filename,savedPath:s.savedPath,size:s.blob.size}:s.binary||null,
            text:!s.raw&&!s.blob&&!s.binary?s.bodyEl.textContent.slice(0,5000):''};
    });
    return NP.data.save('responses',{active:activeRespId,list}).catch(e=>console.error(e));
}
function restoreResponses(data){
    if(!data||!Array.isArray(data.list))return;
    const LEGACY={'text-green-400':'text-ok','text-red-400':'text-bad','text-yellow-400':'text-accent','text-gray-400':'text-muted'};
    const safeCls=c=>{const v=LEGACY[String(c||'').trim()]||String(c||'');return /^[\w\s/.-]*$/.test(v)?v:''};
    data.list.forEach(e=>{
        if(!e||typeof e.id!=='string'||!/^[\w-]+$/.test(e.id)||RESP.has(e.id))return;
        const s=respFor({id:e.id,name:String(e.name||'Untitled'),method:String(e.method||'GET')});
        Object.assign(s,{loading:false,stat:{text:String(e.stat?.text||''),short:String(e.stat?.short||''),color:safeCls(e.stat?.color)},time:String(e.time||''),size:String(e.size||''),
            headers:Array.isArray(e.headers)?e.headers:[],tests:Array.isArray(e.tests)?e.tests:[],logs:Array.isArray(e.logs)?e.logs:[],raw:'',blob:null,stream:false,events:0});
        if(e.raw)renderTextBody(s,String(e.raw));
        else if(e.binary){s.binary=e.binary;s.savedPath=String(e.binary.savedPath||'');s.bodyEl.innerHTML=`<div class="empty">${ic('deployed_code','ms-lg text-muted')}<p class="empty-title mt-2 mono break-all">${esc(e.binary.filename)}</p><p class="hint mono mt-1">${fmtB(+e.binary.size||0)}</p><p class="hint">From the previous session</p>${s.savedPath?`<p class="hint text-ok mt-2 break-all">Saved to ${esc(s.savedPath)}</p><div class="mt-4"><button onclick="showSavedFile()" class="btn">${ic('folder_open','ms-sm')}Show in folder</button></div>`:''}</div>`}
        else if(e.rawDropped)s.bodyEl.innerHTML='<span class="text-muted">Body not restored (larger than 1 MB). Send the request again to see it.</span>';
        else s.bodyEl.textContent=String(e.text||'');
    });
    if(typeof data.active==='string'&&RESP.has(data.active))activeRespId=data.active;
    renderResp();
}

// ==================== RESPONSE SEARCH / JSONPATH FILTER ====================
let filterTimer=null,filterSig='',filterState={on:false,ranges:[],idx:-1};
function onRespFilter(){clearTimeout(filterTimer);filterTimer=setTimeout(applyRespFilter,200)}
function clearMarks(){RV.dec?.clear();RV.dec=null;RV.curDec?.clear();RV.curDec=null}
function applyRespFilter(){
    clearTimeout(filterTimer);
    clearMarks();filterState={on:false,ranges:[],idx:-1};
    const info=$('rFilterInfo');info.textContent='';
    const s=curResp(),q=$('rFilter').value.trim();
    // A JSONPath result is shown in the same viewer on its own model; leaving the filter brings the response back.
    if(RV.fmodel){if(s?.model&&RV.ed?.getModel()===RV.fmodel)RV.ed.setModel(s.model);RV.fmodel.dispose();RV.fmodel=null}
    if(!s||!q||s.loading)return;
    if(q.startsWith('$')){
        let data;try{data=JSON.parse(s.raw)}catch{info.textContent='not JSON';return}
        let out;try{out=jsonPath(data,q)}catch(e){info.textContent=errMsg(e);return}
        mountViewer(s);
        RV.fmodel=monaco.editor.createModel(out.length?JSON.stringify(out.length===1?out[0]:out,null,2):'No match',out.length?'json':'plaintext');
        RV.ed.setModel(RV.fmodel);filterState.on=true;info.textContent=`${out.length} match${out.length===1?'':'es'}`;
        return;
    }
    if(!s.model){info.textContent='nothing to search';return}
    mountViewer(s);
    const ranges=s.model.findMatches(q,false,false,false,null,false,2000).map(m=>m.range);
    filterState={on:true,ranges,idx:-1};
    if(!ranges.length){info.textContent='0 found';return}
    RV.dec=RV.ed.createDecorationsCollection(ranges.map(range=>({range,options:{inlineClassName:'np-hit'}})));
    gotoMatch(0);
}
function gotoMatch(i){
    const{ranges}=filterState;if(!ranges.length)return;
    filterState.idx=(i+ranges.length)%ranges.length;
    const r=ranges[filterState.idx];
    // Setting the position also unfolds a region that hides the match.
    RV.ed.setPosition(r.getStartPosition());RV.ed.revealRangeInCenterIfOutsideViewport(r);
    (RV.curDec??=RV.ed.createDecorationsCollection()).set([{range:r,options:{inlineClassName:'np-hit-cur'}}]);
    $('rFilterInfo').textContent=`${filterState.idx+1}/${ranges.length}${ranges.length>=2000?'+':''}`;
}
function nextMatch(back){if(!filterState.ranges.length){applyRespFilter();return}gotoMatch(filterState.idx+(back?-1:1))}

/** JSONPath subset: $ . .. * [n] [n,m] [a:b] ['key'] [?(@.x == 1 && @.y)] with == != < <= > >= =~ /regex/. */
function jsonPath(root,path){
    const p=path.trim(),ident=/^[A-Za-z_$][\w$-]*/;let i=1,nodes=[root];
    const own=(o,k)=>Object.prototype.hasOwnProperty.call(o,k);
    const children=v=>Array.isArray(v)?v:v&&typeof v==='object'?Object.values(v):[];
    const descendants=v=>{const out=[v],st=[v];while(st.length){for(const c of children(st.pop())){out.push(c);if(c&&typeof c==='object')st.push(c)}}return out};
    const apply=(list,sel)=>{const out=[];for(const v of list){
        if(sel.k==='name'){if(v&&typeof v==='object'&&!Array.isArray(v)&&own(v,sel.v))out.push(v[sel.v]);else if(Array.isArray(v)&&sel.v==='length')out.push(v.length)}
        else if(sel.k==='names'){if(v&&typeof v==='object')sel.v.forEach(n=>{if(own(v,n))out.push(v[n])})}
        else if(sel.k==='all')out.push(...children(v));
        else if(sel.k==='index'){if(Array.isArray(v))sel.v.forEach(n=>{const j=n<0?v.length+n:n;if(j>=0&&j<v.length)out.push(v[j])})}
        else if(sel.k==='slice'){if(Array.isArray(v))out.push(...v.slice(sel.a,sel.b))}
        else if(sel.k==='filter'){for(const c of children(v))if(sel.fn(c))out.push(c)}
    }return out};
    const bracket=()=>{
        const end=jpClose(p,i),inner=p.slice(i+1,end).trim();i=end+1;
        if(inner==='*')return{k:'all'};
        if(inner.startsWith('?'))return{k:'filter',fn:jpFilter(inner.slice(1))};
        if(/^-?\d*:-?\d*$/.test(inner)){const[a,b]=inner.split(':');return{k:'slice',a:a===''?undefined:+a,b:b===''?undefined:+b}}
        if(/^-?\d+(\s*,\s*-?\d+)*$/.test(inner))return{k:'index',v:inner.split(',').map(Number)};
        const names=[...inner.matchAll(/'((?:[^'\\]|\\.)*)'|"((?:[^"\\]|\\.)*)"/g)].map(m=>(m[1]??m[2]).replace(/\\(.)/g,'$1'));
        if(names.length)return{k:'names',v:names};
        throw new Error(`Bad selector [${inner}]`);
    };
    const name=()=>{if(p[i]==='*'){i++;return{k:'all'}}const m=ident.exec(p.slice(i));if(!m)throw new Error(`Expected a name at position ${i}`);i+=m[0].length;return{k:'name',v:m[0]}};
    if(p[0]!=='$')throw new Error('JSONPath must start with $');
    while(i<p.length){
        if(p.startsWith('..',i)){i+=2;nodes=nodes.flatMap(descendants);nodes=apply(nodes,p[i]==='['?bracket():name())}
        else if(p[i]==='.'){i++;nodes=apply(nodes,name())}
        else if(p[i]==='[')nodes=apply(nodes,bracket());
        else throw new Error(`Unexpected "${p[i]}" at position ${i}`);
    }
    return nodes;
}
function jpClose(p,i){let depth=0,q=null;for(let j=i;j<p.length;j++){const c=p[j];if(q){if(c==='\\'){j++;continue}if(c===q)q=null;continue}if(c==="'"||c==='"'){q=c;continue}if(c==='['||c==='(')depth++;else if(c===']'||c===')'){depth--;if(depth===0)return j}}throw new Error('Unclosed [')}
function jpSplit(s,sep){const out=[];let q=null,last=0;for(let j=0;j<s.length;j++){const c=s[j];if(q){if(c==='\\'){j++;continue}if(c===q)q=null;continue}if(c==="'"||c==='"'){q=c;continue}if(s.startsWith(sep,j)){out.push(s.slice(last,j));last=j+sep.length;j+=sep.length-1}}out.push(s.slice(last));return out.map(x=>x.trim())}
function jpFilter(expr){
    let e=expr.trim();if(e.startsWith('(')&&e.endsWith(')'))e=e.slice(1,-1).trim();
    const ors=jpSplit(e,'||').map(o=>jpSplit(o,'&&').map(jpTerm));
    return v=>ors.some(ands=>ands.every(t=>t(v)));
}
function jpTerm(t){
    const m=/^(!?)@((?:\.[A-Za-z_$][\w$-]*|\[\s*(?:'[^']*'|"[^"]*"|\d+)\s*\])*)\s*(?:(==|!=|<=|>=|<|>|=~)\s*(.+))?$/.exec(t);
    if(!m)throw new Error('Unsupported filter: '+t);
    const segs=[...m[2].matchAll(/\.([A-Za-z_$][\w$-]*)|\[\s*(?:'([^']*)'|"([^"]*)"|(\d+))\s*\]/g)].map(x=>x[1]??x[2]??x[3]??+x[4]);
    const get=v=>segs.reduce((o,k)=>o!=null&&typeof o==='object'?o[k]:undefined,v);
    const truthy=x=>x!==undefined&&x!==null&&x!==false;
    if(!m[3])return m[1]?v=>!truthy(get(v)):v=>truthy(get(v));
    const lit=jpLiteral(m[4].trim()),op=m[3];
    return v=>{const x=get(v);switch(op){case'==':return x==lit;case'!=':return x!=lit;case'<':return x<lit;case'>':return x>lit;case'<=':return x<=lit;case'>=':return x>=lit;default:return lit instanceof RegExp&&lit.test(String(x))}};
}
function jpLiteral(s){if(/^'.*'$|^".*"$/.test(s))return s.slice(1,-1);if(/^-?\d+(\.\d+)?$/.test(s))return+s;if(s==='true')return true;if(s==='false')return false;if(s==='null')return null;const r=/^\/(.*)\/([gimsuy]*)$/.exec(s);if(r)return new RegExp(r[1],r[2].replace('g',''));throw new Error('Bad value: '+s)}

// ==================== cURL ====================
const CURL_RE=/^\s*curl(\.exe)?\s/i;
const shq=s=>"'"+String(s).replace(/'/g,"'\\''")+"'";
/** Same resolution as sending (variables, global headers, inherited auth); pre-request scripts are not run. */
function curlFor(req){
    const V=varsFor(req),m=req.method||'GET',parts=[];
    if(m==='MCP'){
        const mc=req.mcpCfg||{};let params;try{params=JSON.parse(rv(mc.params||'{}',V))}catch{params={}}
        const h=buildHeaders(req.headers,V);applyAuth(h,effectiveAuth(req).auth,V);hdrDel(h,'Content-Type');hdrDel(h,'Accept');h['Content-Type']='application/json';h['Accept']='application/json, text/event-stream';
        parts.push(`curl -X POST ${shq(normUrl(applyPathVars(rv(req.url.trim(),V),req.pathVars,V)))}`);
        Object.entries(h).forEach(([k,v])=>parts.push(`-H ${shq(k+': '+v)}`));
        parts.push(`--data-raw ${shq(JSON.stringify({jsonrpc:'2.0',id:1,method:mc.method==='custom'?mc.custom:mc.method,params}))}`);
        return parts.join(' \\\n  ');
    }
    const{url,headers}=resolveTarget(req,V);
    if(m==='SSE'){if(!hdrHas(headers,'Accept'))headers['Accept']='text/event-stream';parts.push(`curl -N ${shq(url)}`)}
    else parts.push(m==='GET'?`curl ${shq(url)}`:m==='HEAD'?`curl -I ${shq(url)}`:`curl -X ${m} ${shq(url)}`);
    const B=req.body||{},bt=B.type||'none',hasBody=!['GET','HEAD','SSE'].includes(m)&&bt!=='none';
    if(hasBody&&bt==='json'&&!hdrHas(headers,'Content-Type'))headers['Content-Type']='application/json';
    if(hasBody&&bt==='form-data')hdrDel(headers,'Content-Type');
    Object.entries(headers).forEach(([k,v])=>parts.push(`-H ${shq(k+': '+v)}`));
    if(hasBody){
        const on=f=>f.enabled&&f.key;
        if(bt==='json')parts.push(`--data-raw ${shq(rv(B.json||'',V))}`);
        else if(bt==='raw')parts.push(`--data-raw ${shq(rv(B.raw||'',V))}`);
        else if(bt==='x-www-form-urlencoded')(B.urlEncoded||[]).filter(on).forEach(f=>parts.push(`--data-urlencode ${shq(rv(f.key,V)+'='+rv(f.value,V))}`));
        else if(bt==='form-data')(B.formData||[]).filter(on).forEach(f=>parts.push(f.type==='file'?`-F ${shq(rv(f.key,V)+'=@'+rv(f.value,V))}`:`--form-string ${shq(rv(f.key,V)+'='+rv(f.value,V))}`));
    }
    return parts.join(' \\\n  ');
}
async function copyCurl(){try{const req=reqForSend();if(!(req.url||'').trim())return toast('Enter URL','warning');await NP.clipboard.writeText(curlFor(req));toast('Copied as cURL (pre-request scripts are not run)','success')}catch(e){toast(errMsg(e),'error')}}
function curlFields(p){const n=newR();return{method:p.method,url:p.url,params:p.params||[],pathVars:[],headers:p.headers||[],body:{...n.body,...p.body},auth:{...n.auth,...p.auth}}}
function newFromCurl(p){
    const r={...newR(),...curlFields(p),name:p.name||'From curl'};
    const loc=S.activeId&&fParent(S.activeId),target=loc?loc.p:S.collections[0];if(!target)return;
    target.items.push(r);target._c=false;save();renderSB();loadR(r.id);toast('New request created from curl','success');
}
/** Pasting a curl command into the URL bar fills the open request (or creates one). */
async function onUrlPaste(ev){
    const text=ev.clipboardData?.getData('text')||'';if(!CURL_RE.test(text))return;
    ev.preventDefault();
    try{
        const d=await NP.collections.convert(text);if(d.kind!=='curl')return;
        const r=S.activeId&&fById(S.activeId);
        if(!r)return newFromCurl(d.request);
        saveR(true);Object.assign(r,curlFields(d.request));fillForm(r);renderSB();renderTabs();save();toast('Request filled from curl','success');
    }catch(e){toast('Could not read the curl command: '+errMsg(e),'error')}
}

// ==================== SETTINGS ====================
async function openSettings(){
    try{apiInfo=await NP.app.info()}catch{}
    const st=apiInfo?.settings||{};
    $('setCfgPath').textContent=apiInfo?.configPath||'';
    $('setTimeout').value=+((st.requestTimeoutMs??1800000)/60000).toFixed(2);
    $('setMaxResp').value=st.maxResponseMB??256;$('setScriptTimeout').value=(st.scriptTimeoutMs??15000)/1000;
    $('setMaxTabs').value=st.maxResponseTabs??20;$('setHistory').value=st.historyLimit??200;
    $('setRestore').checked=st.restoreResponses!==false;$('setWatch').checked=st.watchApiDir!==false;
    $('setInsecure').value=(st.insecureHosts||[]).join('\n');$('setPorts').value=(st.allowedUnsafePorts||[]).join(', ');
    openM('settingsModal');
}
async function saveSettings(){
    const num=id=>Number($(id).value);
    const patch={requestTimeoutMs:Math.round(num('setTimeout')*60000),maxResponseMB:num('setMaxResp'),scriptTimeoutMs:Math.round(num('setScriptTimeout')*1000),
        maxResponseTabs:num('setMaxTabs'),historyLimit:num('setHistory'),restoreResponses:$('setRestore').checked,watchApiDir:$('setWatch').checked,
        insecureHosts:$('setInsecure').value.split(/[\s,]+/).filter(Boolean),allowedUnsafePorts:$('setPorts').value.split(/[\s,;]+/).filter(Boolean).map(Number)};
    try{
        apiInfo=await NP.settings.update(patch);closeM('settingsModal');toast('Settings saved','success');
        const lim=setting('historyLimit',200);if(HIST.length>lim){HIST.length=lim;saveHistorySoon();if(sbView==='history')renderHistory()}
        saveResponsesSoon();
        if(apiInfo.restartNeeded&&await uiConfirm('The allowed-ports setting takes effect after a restart. Restart NovaPulse now?',{title:'Restart needed',okText:'Restart now'})){await flushAll();NP.app.relaunch()}
    }catch(e){toast(errMsg(e),'error')}
}
async function flushAll(){if(S.activeId)saveR(true);await persistNow();await Promise.all([saveHistoryNow(),saveResponsesNow()])}

// ==================== KEYBOARD SHORTCUTS ====================
const SHORTCUTS=[['Ctrl+Enter','Send request'],['Ctrl+.','Stop the running request'],['Ctrl+S','Save request'],['Ctrl+N','New request (in the current folder)'],
    ['Ctrl+W','Close request tab'],['Ctrl+Tab / Ctrl+Shift+Tab','Next / previous request tab'],['Ctrl+L','Focus the URL bar'],['Ctrl+Shift+C','Copy request as cURL'],
    ['Ctrl+F','Find in response (Enter = next, Shift+Enter = previous)'],['Ctrl+Shift+F','Search collections'],['Ctrl+H','Show / hide history'],
    ['Ctrl+,','Settings'],['F1 / Ctrl+/','This list'],['Esc','Close dialog']];
function openShortcuts(){$('kbdList').innerHTML=SHORTCUTS.map(([k,d])=>`<tr class="rule-b"><td class="py-2 pr-4 whitespace-nowrap">${k.split(' / ').map(x=>x.split(/\+(?=.)/).map(p=>`<kbd>${esc(p)}</kbd>`).join('+')).join(' / ')}</td><td class="py-2 text-ink-2">${esc(d)}</td></tr>`).join('');openM('kbdModal')}
function newReqHere(){const loc=S.activeId&&fParent(S.activeId);addReq(loc?loc.p.id:undefined)}
function cycleTab(d){const tabs=(S.openTabs||[]).filter(id=>fById(id));if(tabs.length<2)return;const i=tabs.indexOf(S.activeId);loadR(tabs[(i+d+tabs.length)%tabs.length])}
function onGlobalKey(e){
    const mod=e.ctrlKey||e.metaKey,k=e.key,lk=k.length===1?k.toLowerCase():k,sh=e.shiftKey;
    if(k==='Escape'){
        $('ctxMenu').classList.add('hidden');
        if(!$('dlgModal').classList.contains('hidden'))return; // handled by the dialog itself
        const open=[...document.querySelectorAll('body > .modal:not(.hidden)')];
        if(open.length){e.preventDefault();closeM(open[open.length-1].id)}
        return;
    }
    if(k==='F1'||(mod&&k==='/')){e.preventDefault();openShortcuts();return}
    if(!mod)return;
    const act={
        s:!sh&&(()=>saveR()),Enter:()=>sendReq(),n:!sh&&newReqHere,w:!sh&&(()=>{if(S.activeId)closeTab(S.activeId)}),Tab:()=>cycleTab(sh?-1:1),
        l:!sh&&(()=>{$('urlInp').focus();$('urlInp').select()}),c:sh&&copyCurl,f:sh?(()=>{setSbView('collections');$('searchInp').focus();$('searchInp').select()}):(()=>{$('rFilter').focus();$('rFilter').select()}),
        h:!sh&&(()=>setSbView(sbView==='history'?'collections':'history')),'.':stopReq,',':openSettings
    }[lk];
    if(act){e.preventDefault();act()}
}

// ==================== FOLDER / COLLECTION SETTINGS ====================
let fsTarget=null;
const isTopId=id=>S.collections.some(c=>c.id===id);
function swFsTab(btn){const t=btn.dataset.fs;btn.parentElement.querySelectorAll('button').forEach(b=>b.classList.toggle('tab-active',b===btn));['auth','pre','test','vars'].forEach(x=>$('fs-'+x).classList.toggle('hidden',x!==t))}
function swFsAuth(){const t=$('fsAType').value;$('fsBearer').classList.toggle('hidden',t!=='bearer');$('fsBasic').classList.toggle('hidden',t!=='basic');$('fsKey').classList.toggle('hidden',t!=='apikey')}
function fsVarRow(v){return`<div class="fsv flex gap-2 items-center"><input type="checkbox" class="fsv-en" title="Enabled" aria-label="Enabled" ${v.enabled!==false?'checked':''}><input type="text" class="fsv-k flex-1 inp mono" aria-label="Name" placeholder="name" value="${esc(v.key)}"><input type="text" class="fsv-v flex-1 inp mono" aria-label="Value" placeholder="value" value="${esc(v.value)}"><button onclick="this.parentElement.remove()" class="icon-btn danger" title="Remove" aria-label="Remove variable">${ic('close')}</button></div>`}
function addFsVar(){$('fsVarList').insertAdjacentHTML('beforeend',fsVarRow({key:'',value:'',enabled:true}))}
function openFolderSettings(id){
    $('ctxMenu').classList.add('hidden');
    const f=fById(id);if(!f||!f.items)return;fsTarget=id;const top=isTopId(id);
    $('fsTitle').textContent=`${top?'Collection':'Folder'} settings: ${f.name}`;
    const a=f.auth||{},sel=$('fsAType');
    sel.querySelector('option[value="inherit"]').hidden=top;
    sel.value=!a.type||a.type==='inherit'?(top?'none':'inherit'):a.type;
    $('fsPrefix').value=a.prefix??'Bearer';$('fsTok').value=a.bearer||'';$('fsHdr').value=a.headerName||'Authorization';
    $('fsUser').value=a.basicUser||'';$('fsPass').value=a.basicPass||'';$('fsAkN').value=a.akN||'';$('fsAkV').value=a.akV||'';$('fsAkI').value=a.akI==='query'?'query':'header';
    const other=f.auth==null&&f._pm?.auth?.type&&!['bearer','basic','apikey','noauth'].includes(f._pm.auth.type)?f._pm.auth.type:'';
    $('fsAuthNote').classList.toggle('hidden',!other);
    $('fsAuthNote').textContent=other?`This ${top?'collection':'folder'} uses "${other}" auth, which NovaPulse can't send. It stays in the file unless you pick another type here.`:'';
    swFsAuth();
    Ed.fsPre.setValue(f.preScript||'');Ed.fsTest.setValue(f.testScript||'');
    $('fsVarsBtn').classList.toggle('hidden',!top);$('fsVarList').innerHTML=(top?f.vars||[]:[]).map(fsVarRow).join('');
    swFsTab(document.querySelector('[data-fs="auth"]'));openM('folderModal');
}
function saveFolderSettings(){
    const f=fById(fsTarget);if(!f)return;const top=isTopId(f.id),t=$('fsAType').value;
    // Leave "not set" alone when nothing was chosen, so saving without changes doesn't touch the file.
    if(!(f.auth==null&&(t==='inherit'||(top&&t==='none'))))
        f.auth=t==='inherit'?{type:'inherit'}:{type:t,bearer:$('fsTok').value,prefix:$('fsPrefix').value,headerName:$('fsHdr').value||'Authorization',basicUser:$('fsUser').value,basicPass:$('fsPass').value,akN:$('fsAkN').value,akV:$('fsAkV').value,akI:$('fsAkI').value==='query'?'query':'header'};
    f.preScript=keepEol(f.preScript,Ed.fsPre.getValue());f.testScript=keepEol(f.testScript,Ed.fsTest.getValue());
    if(top)f.vars=[...document.querySelectorAll('#fsVarList .fsv')].map(r=>({key:r.querySelector('.fsv-k').value.trim(),value:r.querySelector('.fsv-v').value,enabled:r.querySelector('.fsv-en').checked})).filter(v=>v.key);
    closeM('folderModal');save();renderSB();renderInheritInfo();toast('Settings saved','success');
}

// ==================== ENVIRONMENT IMPORT / EXPORT (Postman format) ====================
async function exportEnv(scope){
    syncVarsFromDOM();const env=S.environments[S.activeEnv];
    try{const p=scope==='globals'?await NP.env.exportFile('Globals',S.globals,'globals'):await NP.env.exportFile(env.name,env.variables,'environment');if(p)toast('Exported to '+p,'success')}catch(e){toast(errMsg(e),'error')}
}
function applyEnvImport(d){
    const varsOpen=!$('varsModal').classList.contains('hidden');if(varsOpen)syncVarsFromDOM();
    const n=Object.keys(d.variables||{}).length;
    if(d.scope==='globals'){Object.assign(S.globals,d.variables);toast(`Imported ${n} global variable(s)`,'success')}
    else{const ex=S.environments.find(e=>e.name===d.name);if(ex)Object.assign(ex.variables,d.variables);else S.environments.push({name:d.name,variables:{...d.variables}});toast(`${ex?'Updated':'Added'} environment "${d.name}" (${n} variables)`,'success')}
    save();updEnvSel();onEnvChanged();if(varsOpen)openVars();
}

// ==================== INIT ====================
function applyState(st){
    if(!st||typeof st!=='object')return;
    if(Array.isArray(st.environments)&&st.environments.length)S.environments=st.environments.filter(e=>e&&typeof e==='object').map(e=>({name:String(e.name||'Env'),variables:e.variables&&typeof e.variables==='object'?e.variables:{}}));
    if(!S.environments.length)S.environments=[{name:'Default',variables:{}}];
    S.activeEnv=Number.isInteger(st.activeEnv)&&st.activeEnv>=0&&st.activeEnv<S.environments.length?st.activeEnv:0;
    if(st.globals&&typeof st.globals==='object')S.globals=st.globals;
    if(Array.isArray(st.globalHeaders))S.globalHeaders=st.globalHeaders;
    if(Array.isArray(st.openTabs))S.openTabs=st.openTabs;
    if(typeof st.activeId==='string')S.activeId=st.activeId;
    if(Array.isArray(st.collapsed))S.collapsed=st.collapsed;
    if(Array.isArray(st.collectionOrder))S.collectionOrder=st.collectionOrder;
    if(st.ui&&typeof st.ui==='object')S.ui=st.ui;
}
document.addEventListener('DOMContentLoaded',async()=>{
    initGrain();initTips();
    try{applyState(await NP.state.load())}catch(e){console.error(e)}
    stateLoaded=true;
    try{apiInfo=await NP.app.info()}catch{}
    updApiDirLabel();
    try{const h=await NP.data.load('history');if(Array.isArray(h))HIST=h.filter(x=>x&&typeof x.id==='string'&&/^[\w-]+$/.test(x.id)&&x.req&&typeof x.req==='object')}catch(e){console.error(e)}
    const restoreId=S.activeId;S.activeId=null;
    // Monaco is loading since startup; if it failed the editors fall back to plain textareas.
    if(await MONACO)monacoSetup();else toast('The code editor could not load; using plain text fields','warning');
    Ed.bj=mkEditor($('bjEd'),'json');
    Ed.br=mkEditor($('brEd'),'plaintext');
    Ed.pre=mkEditor($('preEd'),'javascript');
    Ed.test=mkEditor($('testEd'),'javascript');
    Ed.mcpP=mkEditor($('mcpPEd'),'json');
    Ed.fsPre=mkEditor($('fsPre'),'javascript',{ariaLabel:'Folder pre-request script'});
    Ed.fsTest=mkEditor($('fsTest'),'javascript',{ariaLabel:'Folder post-response script'});
    Ed.mcpH=mkEditor($('mcpHdrs'),'json',{ariaLabel:'MCP headers (JSON)',placeholder:'{"Authorization":"Bearer ..."}',lineNumbers:'off',folding:false,lineDecorationsWidth:8});
    Ed.imp=mkEditor($('impText'),'plaintext',{ariaLabel:'Paste JSON or a curl command',placeholder:'Or paste JSON or a curl command',lineNumbers:'off',folding:false,lineDecorationsWidth:8});
    // The import box holds JSON or a curl command; colour it to match.
    Ed.imp.ed?.onDidChangeModelContent(()=>monaco.editor.setModelLanguage(Ed.imp.ed.getModel(),/^\s*[{[]/.test(Ed.imp.ed.getValue())?'json':/^\s*curl\b/i.test(Ed.imp.ed.getValue())?'shell':'plaintext'));
    const rz=$('resizer'),rp=$('respPanel'),mp=$('mainSplit');let sy,sh;
    rz.addEventListener('mousedown',e=>{sy=e.clientY;sh=rp.offsetHeight;document.addEventListener('mousemove',mm);document.addEventListener('mouseup',mu);e.preventDefault()});
    function mm(e){rp.style.height=Math.max(100,Math.min(sh+(sy-e.clientY),mp.offsetHeight-200))+'px'}
    function mu(){document.removeEventListener('mousemove',mm);document.removeEventListener('mouseup',mu)}
    const sAside=$('sidebarAside'),sRz=$('sideResizer');let sx,sw;
    const savedW=parseInt(S.ui.sidebarWidth||'',10);
    if(savedW)sAside.style.width=Math.max(180,Math.min(savedW,600))+'px';
    sRz.addEventListener('mousedown',e=>{sx=e.clientX;sw=sAside.offsetWidth;document.body.style.userSelect='none';document.addEventListener('mousemove',smm);document.addEventListener('mouseup',smu);e.preventDefault()});
    function smm(e){sAside.style.width=Math.max(180,Math.min(sw+(e.clientX-sx),600))+'px'}
    function smu(){document.removeEventListener('mousemove',smm);document.removeEventListener('mouseup',smu);document.body.style.userSelect='';S.ui.sidebarWidth=sAside.offsetWidth;save()}
    renderSB();updEnvSel();updMC();updateGHBadge();addP();addH();updateAuthPrefixPills();updateAuthPreview();
    document.addEventListener('click',()=>$('ctxMenu').classList.add('hidden'));
    // Rows and tabs are divs with role=button: make Enter and Space activate them.
    document.addEventListener('keydown',e=>{if((e.key==='Enter'||e.key===' ')&&e.target.matches?.('[role="button"][tabindex]')){e.preventDefault();e.target.click()}});
    document.addEventListener('keydown',onGlobalKey);
    sandboxInit();
    renderResp();
    // Live elapsed time for long-running requests.
    setInterval(()=>{const s=curResp();if(s&&s.loading&&!s.time)paintRespStatus(s)},100);
    NP.sse.onEvent(onSseEvent);
    NP.collections.onExternalChange(onExternalChange);
    NP.app.onCommand(cmd=>{if(cmd==='settings')openSettings();else if(cmd==='shortcuts')openShortcuts()});
    // Flush in-progress edits before the window closes so nothing is lost.
    NP.app.onFlushRequest(async()=>{try{await flushAll()}finally{NP.app.flushDone()}});
    window.addEventListener('beforeunload',()=>{if(!stateLoaded)return;if(S.activeId)saveR(true);clearTimeout(persistTimer);NP.app.persistFinal(statePayload(),colsReady?S.collections:null);if(histTimer)saveHistoryNow();if(respSaveTimer)saveResponsesNow()});
    let res;
    try{res=await NP.collections.load();colsReady=true}
    catch(e){res={collections:[],errors:[]};toast('Could not read the API folder: '+errMsg(e),'error')}
    if(colsReady)applyLoadResult(res);
    else{S.collections=[];renderSB()}
    S.openTabs=(S.openTabs||[]).filter(id=>fById(id));
    if(setting('restoreResponses',true)){try{restoreResponses(await NP.data.load('responses'))}catch(e){console.error(e)}}
    if(restoreId&&fById(restoreId))loadR(restoreId);
    else if(S.openTabs.length)loadR(S.openTabs[0]);
    else renderTabs();
    window.__npReady=true;
});
