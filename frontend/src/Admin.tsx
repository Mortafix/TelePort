import AnalysisPlanner from './AnalysisPlanner';
import Toast from './Toast';
import {ProfileEditor,ChatEditor,RemovedChats} from './personalization';
import {Select,DateInput,Dialog} from './controls';
import {useEffect,useRef,useState} from 'react';
import {Check,Copy,Eye,EyeOff,KeyRound,LoaderCircle,MessageSquare,Plus,RefreshCw,Send,Settings2,ShieldCheck,X,Trash2,Brain,Search} from './icons';
import {api,date,Json,num} from './api';
import {Avatar,Empty,ErrorNotice,Panel,Spinner} from './components';

export default function Admin({chats,onOpen,onRefresh}:{chats:Json[],onOpen:(id:string)=>void,onRefresh:()=>void}){
  const [tab,setTab]=useState('conversations');
  const [profileOpened,setProfileOpened]=useState(false);
  const [managed,setManaged]=useState<Json|null>(null),[removing,setRemoving]=useState<Json|null>(null),[analysisChat,setAnalysisChat]=useState<Json|null>(null),[analysisNotice,setAnalysisNotice]=useState('');
  const [status,setStatus]=useState<Json|null>(null),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(''),[revealed,setRevealed]=useState<Record<string,string>>({}),[editing,setEditing]=useState(''),[newPassword,setNewPassword]=useState('');
  const [reconnect,setReconnect]=useState(false),[phone,setPhone]=useState(''),[code,setCode]=useState(''),[twofa,setTwofa]=useState(''),[step,setStep]=useState('phone'),[dialogs,setDialogs]=useState<Json[]|null>(null),[selectedDialogs,setSelectedDialogs]=useState<string[]>([]),[importing,setImporting]=useState(false),[dialogQuery,setDialogQuery]=useState('');
  useEffect(()=>{let active=true;async function load(){try{const data=await api('/admin/status');if(active)setStatus(data);}catch(e){if(active)setError((e as Error).message);}}load();const timer=setInterval(load,4000);return()=>{active=false;clearInterval(timer);};},[]);
  useEffect(()=>{if(!Object.keys(revealed).length)return;const timer=setTimeout(()=>setRevealed({}),30000);return()=>clearTimeout(timer);},[revealed]);
  async function act(key:string,fn:()=>Promise<any>,success?:string){setBusy(key);setError('');setNotice('');try{const result=await fn();if(success)setNotice(success);setStatus(await api('/admin/status'));onRefresh();return result;}catch(e){setError((e as Error).message);}finally{setBusy('');}}
  async function reveal(id:string,copy=false){await act(`password-${id}`,async()=>{const data=await api(`/admin/chats/${encodeURIComponent(id)}/password`);if(copy){try{await navigator.clipboard.writeText(data.password||'');setNotice('Password copiata.');}catch{throw new Error('Copia non disponibile: usa un browser con connessione sicura.');}}else setRevealed(v=>({...v,[id]:data.password||''}));});}
  async function connect(){const response=await act('connect',()=>api('/admin/telegram/connect',{phone}));if(response)setStep(response.status==='connected'?'connected':response.status==='password_required'?'password':'code');}
  async function verify(){const response=await act('verify',()=>api('/admin/telegram/verify',{code,password:twofa||undefined}));if(response){if(response.status==='password_required'){setStep('password');setCode('');}else{setStep('connected');setCode('');setTwofa('');setPhone('');setNotice('Account Telegram collegato.');}}}
  async function listDialogs(){setDialogQuery('');setImporting(true);setDialogs(null);setSelectedDialogs([]);const result=await act('dialogs',()=>api('/admin/telegram/dialogs'));if(result)setDialogs(result.items||result);}
  const telegram=status?.telegram||{},openai=status?.openai||{},jobs:Json[]=status?.jobs||[];
  const syncJobs=jobs.filter(job=>job.kind==='sync');
  const latestBatch=syncJobs.find(job=>!job.chat_id);
  const syncing=latestBatch&&isActive(latestBatch);
  const syncVersion=syncJobs.map(job=>[job.id,job.status,job.progress?.synced?.length].join(':')).join(',');
  const previousSync=useRef<string|null>(null);
  useEffect(()=>{
    if(!status)return;
    const previous=previousSync.current;
    previousSync.current=syncVersion;
    if(previous!==null&&previous!==syncVersion)onRefresh();
  },[status,syncVersion,onRefresh]);
  const activeAnalyses=jobs.filter(job=>job.kind==='analyze'&&isActive(job));
  const completing=activeAnalyses.some(job=>!job.chat_id);
  const pending=chats.reduce((sum,chat)=>{
    const value=status?.analysis_progress?.[chat.id];
    return value&&!activeAnalyses.some(job=>job.chat_id===chat.id)?sum+value.total-value.completed:sum;
  },0);
  const count=Math.min(pending,openai.analysis_limit||0,1000);
  async function completeAnalysis(){
    const job=await act('complete-analysis',()=>api('/admin/analyze/missing',{}));
    if(job)setAnalysisNotice(`Analisi AI in coda per ${num(job.payload.limit)} ${job.payload.limit===1?'momento':'momenti'}.`);
  }
  const normalize=(value:string)=>value.normalize('NFD').replace(/[\u0300-\u036f]/g,'').toLocaleLowerCase('it-IT');
  const matchingDialogs=(dialogs||[]).filter(d=>normalize(`${d.title||d.name||''} ${d.username||''}`).includes(normalize(dialogQuery.trim().replace(/^@/,''))));
  return <div className="admin-page"><div className="page-heading"><div className="page-identity"><span className="page-icon"><Settings2 size={29}/></span><div><h1>Amministrazione</h1></div></div></div>{error&&<ErrorNotice message={error} onDismiss={()=>setError('')}/>} {notice&&<div className="notice success" role="status"><Check size={18}/>{notice}</div>}
  {analysisChat&&<Dialog title={`Analisi ${analysisChat.title}`} onClose={()=>setAnalysisChat(null)}><AnalysisPlanner chat={analysisChat} onClose={()=>setAnalysisChat(null)} onQueued={()=>{setAnalysisChat(null);setAnalysisNotice('Analisi dei momenti messa in coda.');onRefresh();}}/></Dialog>}{analysisNotice&&<Toast message={analysisNotice} onClose={()=>setAnalysisNotice('')}/>}<nav className="admin-tabs" aria-label="Sezioni amministrazione">{[['profile','Profilo'],['connections','Connessioni'],['conversations','Conversazioni'],['logs','Attività e log']].map(([id,label])=><button key={id} className={tab===id?'active':''} aria-pressed={tab===id} onClick={()=>{setTab(id);if(id==='profile')setProfileOpened(true);}}>{label}</button>)}</nav><div hidden={tab!=='profile'}>{profileOpened&&<ProfileEditor/>}</div>{removing&&<Dialog title={`Elimina ${removing.title}`} onClose={()=>{if(!busy)setRemoving(null);}}><div className="delete-confirm"><h2>Eliminare {removing.title}?</h2><p>La conversazione verrà rimossa dal portale. Potrai ripristinarla da Conversazioni rimosse. Nessun messaggio verrà eliminato da Telegram.</p>{error&&<ErrorNotice message={error}/>}<div><button className="button" disabled={!!busy} onClick={()=>setRemoving(null)}>Annulla</button><button className="button danger" disabled={!!busy} onClick={()=>act('remove',async()=>{await api(`/admin/chats/${encodeURIComponent(removing.id)}/remove`,{});setRemoving(null);},'Conversazione rimossa.')}>{busy?'Eliminazione…':'Conferma eliminazione'}</button></div></div></Dialog>}{managed&&<Dialog title={`Gestisci ${managed.title}`} onClose={()=>setManaged(null)}><ChatEditor key={managed.id} chat={managed} onClose={()=>setManaged(null)} onSaved={onRefresh}/></Dialog>}<div hidden={tab!=='connections'}><Panel title="Account Telegram"><div className="telegram-status"><span className="telegram-avatar"><Send size={24}/></span><div><span className={`connection-status ${telegram.connected?'connected':''}`}><i/>{telegram.connected?'Collegato':telegram.configured?'Da collegare':'Da configurare'}</span><p className="telegram-description">{telegram.connected?'Connessione disponibile per aggiornamento':telegram.configured?'Collega il tuo account':'Configura le credenziali nel file .env'}</p></div><div className="telegram-actions"><button className="button" disabled={!telegram.configured} onClick={()=>{setReconnect(!reconnect);setStep('phone');setNotice('');}}><RefreshCw size={16}/>{telegram.connected?'Ricollega account':'Collega account'}</button><button className="button primary" disabled={!!busy||syncing||!telegram.configured||(!telegram.connected&&telegram.state!=='not_verified')||!chats.length||status?.demo} onClick={()=>act('sync',()=>api('/admin/sync',{}))}><RefreshCw size={16} className={busy==='sync'?'spin':''}/>Aggiorna tutte le chat</button></div></div>
  {latestBatch&&<div className="sync-summary" role="status"><span>{syncSummary(latestBatch,chats)}</span><button className="text-button" onClick={()=>setTab('logs')}>Attività e log</button></div>}
  {reconnect&&<div className="connect-form"><div className="section-heading"><div><h3>Collega il tuo account</h3><p>Il codice arriva su Telegram. La password 2FA viene richiesta solo se attiva.</p></div><button className="icon-button" aria-label="Chiudi collegamento" onClick={()=>{setReconnect(false);setCode('');setTwofa('');}}><X size={17}/></button></div><div className="connection-steps"><span className={step==='phone'?'current':''}>Numero di telefono</span><span className={step==='code'?'current':''}>Codice Telegram</span><span className={step==='password'?'current':''}>Verifica 2FA</span></div>{step==='connected'?<div className="notice success"><Check size={18}/>Account collegato correttamente.</div>:<form onSubmit={(e:any)=>{e.preventDefault();step==='phone'?connect():verify();}}>{step==='phone'?<label>Numero di telefono<input type="tel" autoComplete="tel" placeholder="+39 …" required value={phone} onChange={(e:any)=>setPhone(e.target.value)}/></label>:step==='code'?<label>Codice ricevuto su Telegram<input type="text" inputMode="numeric" autoComplete="one-time-code" required value={code} onChange={(e:any)=>setCode(e.target.value)}/></label>:<label>Password della verifica in due passaggi<input type="password" autoComplete="off" required value={twofa} onChange={(e:any)=>setTwofa(e.target.value)}/></label>}<button className="button primary" disabled={!!busy}>{busy&&<LoaderCircle size={15} className="spin"/>}{step==='phone'?'Ricevi il codice':'Verifica e continua'}</button></form>}</div>}</Panel>
  </div><div hidden={tab!=='conversations'}><Panel title="Conversazioni" action={<div className="conversation-actions">
    <button className="button" disabled={!!busy||!openai.configured||status?.demo||completing||count<1}
      title={status?.demo?'Non disponibile nella demo':!openai.configured?'Configura OpenAI':completing?'Analisi già in coda o in corso':count?`Analizza fino a ${num(count)} momenti mancanti, dai più recenti`:'Nessun momento da analizzare'}
      onClick={completeAnalysis}><Brain size={17}/>{completing?'Analisi AI in corso…':'Completa analisi AI'}</button>
    <button className="button primary" disabled={!telegram.connected||!!busy} onClick={listDialogs}><Plus size={17}/>Importa conversazioni</button></div>}>{chats.length?<div className="table-scroll"><table className="admin-chat-table"><thead><tr><th>Conversazione</th><th>Accesso condiviso</th><th>Password chat</th><th>Analisi sentiment</th><th>Ultimo aggiornamento</th><th><span className="sr-only">Azioni</span></th></tr></thead><tbody>{chats.map((chat,i)=><tr key={chat.id}><td><div className="table-person"><Avatar name={chat.title} image={chat.appearance?.image} index={i} small/><span><strong>{chat.title}</strong><small>{num(chat.message_count)} messaggi</small></span></div></td><td><span className={`protection-chip ${chat.locked?'protected':''}`}><KeyRound size={12}/>{chat.locked?'Protetto':'Riservato all’amministratore'}</span></td><td><button className="button small" aria-label={`Copia password di ${chat.title}`} disabled={!chat.locked||!!busy} onClick={()=>reveal(chat.id,true)}><Copy size={14}/>Copia</button></td><td><AnalysisProgress value={status?.analysis_progress?.[chat.id]||chat.analysis_progress}/></td><td>{chat.last_sync?date(chat.last_sync,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'}):'Mai aggiornato'}</td><td><div className="row-actions"><button className="button small" aria-label={`Gestisci ${chat.title}`} title="Gestisci" onClick={()=>setManaged(chat)}><Settings2 size={15}/></button><button className="button small" aria-label={`Analisi ${chat.title}`} title="Analisi" onClick={()=>setAnalysisChat(chat)}><Brain size={15}/></button><button className="button small" disabled={!!busy} onClick={()=>act(`sync-${chat.id}`,()=>api('/admin/sync',{chat_id:chat.id}),'Aggiornamento messo in coda.')} title="Aggiorna" aria-label={`Aggiorna ${chat.title}`}><RefreshCw size={15}/></button><button className="button small danger" aria-label={`Elimina ${chat.title}`} title="Elimina" onClick={()=>{setError('');setRemoving(chat);}}><Trash2 size={15}/></button></div></td></tr>)}</tbody></table></div>:<Empty title="Il tuo archivio aspetta le prime conversazioni">Collega Telegram e scegli quali chat importare. Nessuna conversazione viene importata automaticamente.</Empty>}
  {importing&&<Dialog title="Importa conversazioni" onClose={()=>{if(!busy)setImporting(false);}}><div className="import-dialogs"><div className="section-heading"><h2>Importa conversazioni</h2><button aria-label="Chiudi importazione" className="icon-button" disabled={!!busy} onClick={()=>setImporting(false)}><X size={18}/></button></div>{error&&<ErrorNotice message={error}/>} {busy==='dialogs'?<Spinner text="Caricamento conversazioni…"/>:dialogs?<><form className="search-field import-search" onSubmit={e=>e.preventDefault()}><Search size={16}/><input autoFocus aria-label="Cerca conversazioni da importare" placeholder="Cerca nome o username…" value={dialogQuery} onChange={e=>setDialogQuery(e.target.value)}/>{dialogQuery&&<button type="button" className="icon-button" aria-label="Cancella ricerca importazioni" onClick={()=>setDialogQuery('')}><X size={14}/></button>}<button className="button small" type="submit">Cerca</button></form><div className="import-count" aria-live="polite">{num(matchingDialogs.length)} di {num(dialogs.length)} conversazioni{selectedDialogs.length>0&&` · ${num(selectedDialogs.length)} ${selectedDialogs.length===1?'selezionata':'selezionate'}`}</div><div className="dialog-list">{matchingDialogs.map(d=><label className="dialog-option" key={d.id}><input type="checkbox" checked={selectedDialogs.includes(String(d.id))} onChange={(e:any)=>setSelectedDialogs(v=>e.target.checked?[...v,String(d.id)]:v.filter(id=>id!==String(d.id)))}/><span><strong>{d.title||d.name}</strong><small>{dialogDetails(d)}</small>{d.imported&&<span className="imported-label">Già importata</span>}</span></label>)}{!matchingDialogs.length&&<p className="import-empty">{dialogs.length?'Nessun risultato. Prova un altro nome o username.':'Nessuna conversazione disponibile.'}</p>}</div><button className="button primary" disabled={!selectedDialogs.length||!!busy} onClick={()=>act('import',async()=>{await api('/admin/telegram/import',{ids:selectedDialogs});setImporting(false);setDialogs(null);},'Importazione messa in coda.')}><Plus size={16}/>Importa selezionate{selectedDialogs.length>0&&` (${selectedDialogs.length})`}</button></>:<button className="button" onClick={listDialogs}>Riprova</button>}</div></Dialog>}</Panel>
  <RemovedChats key={chats.map(c=>c.id).join()} onSaved={onRefresh}/></div><div className="connection-ai" hidden={tab!=='connections'}><Panel title="Analisi AI"><div className="telegram-status"><span className="telegram-avatar ai-avatar"><Brain size={24}/></span><div><span className={`connection-status ${openai.configured?'connected':''}`}><i/>{openai.configured?'Disponibile':'Non configurato'}</span><p className="telegram-description">{openai.configured?`Modello ${openai.model}`:'Configura la chiave OpenAI nel file .env'}</p></div></div></Panel>
  </div><div hidden={tab!=='logs'}><Panel title="Attività e log">{!status?<Spinner/>:!jobs.length?<div className="no-jobs"><Check size={20}/><div><strong>Nessuna attività recente.</strong></div></div>:<div className="jobs-list">{jobs.slice(0,15).map(job=><JobRow key={job.id} job={job} chats={chats}/>)}</div>}</Panel>
  </div></div>;
}

function dialogDetails(dialog:Json){
 const details=[];
 if(dialog.username)details.push(`@${dialog.username}`);
 if(dialog.participants_count!=null)details.push(`${num(dialog.participants_count)} ${dialog.kind==='channel'?'iscritti':'membri'}`);
 else if(dialog.kind==='bot')details.push('Bot Telegram');
 else if(dialog.kind==='channel')details.push('Canale');
 else if(dialog.kind==='group')details.push('Gruppo');
 if(dialog.last_message_at)details.push(`Ultimo messaggio ${date(dialog.last_message_at,{day:'numeric',month:'short',year:'numeric'})}`);
 if(dialog.unread_count>0)details.push(`${num(dialog.unread_count)} ${dialog.unread_count===1?'non letto':'non letti'}`);
 return details.join(' · ')||'Ultimo messaggio non disponibile';
}

function AnalysisProgress({value}:{value?:Json}){const total=value?.total||0,done=value?.completed||0,percent=total?Math.round(done/total*100):0;return <div className="analysis-progress"><div role="progressbar" aria-label="Momenti analizzati" aria-valuemin={0} aria-valuemax={total||1} aria-valuenow={done} aria-valuetext={total?`${done} di ${total} momenti analizzati`:'Nessun momento'}><span style={{transform:`scaleX(${percent/100})`}}/></div><small>{total?`${num(done)}/${num(total)} · ${num(total-done)} da analizzare`:'Nessun momento'}</small></div>}

function isActive(job:Json){
  return ['queued','running','retry'].includes(job.status);
}

function syncSummary(job:Json,chats:Json[]){
  const p=job.progress||{};
  const total=p.chat_total??job.payload?.chat_ids?.length??1;
  const synced=p.synced?.length??(job.status==='complete'?total:0);
  const title=chats.find(c=>c.id===p.chat_id)?.title;
  const stage:Record<string,string>={
    connecting:'Connessione',import:'Download',reconcile:'Verifica modifiche',
    moments:'Aggiornamento momenti',statistics:'Preparazione statistiche',
    waiting:`Pausa richiesta da Telegram (${num(p.wait_seconds)} s)`
  };
  if(p.stage==='statistics')stage.statistics=`Statistiche ${num(p.prepared?.length)}/${num(synced)}`;
  const action=job.status==='queued'?'In coda':job.error||(
    job.status==='running'?[stage[p.stage]||'In corso',title].filter(Boolean).join(' · '):'Completato');
  return `${action} · ${num(synced)}/${num(total)} chat aggiornate · ${num(p.saved)} messaggi scaricati`;
}

function JobRow({job,chats}:{job:Json,chats:Json[]}){
  const p=job.progress||{},sync=job.kind==='sync';
  const total=sync?p.chat_total:p.total||p.total_messages;
  const current=sync?p.synced?.length||0:p.current||p.processed||p.completed||0;
  const percent=job.status==='complete'?100:total?Math.min(100,current/total*100):25;
  const status:Record<string,string>={queued:'In coda',pending:'In coda',running:'In corso',complete:'Completato',completed:'Completato',retry:'Nuovo tentativo',failed:'Da riprovare',retrying:'Nuovo tentativo',cancelled:'Annullato'};
  const stage:Record<string,string>={statistics:'Preparazione delle statistiche aggiornate',request_limit:'Limite di richieste raggiunto. Puoi riprendere con una nuova analisi.'};
  const description=sync?syncSummary(job,chats):job.error||p.message||p.phase||stage[p.stage]||(total?`${num(current)} di ${num(total)} elaborati`:'');
  const failures=Object.entries<string>(p.chat_errors||{});
  return <article className="job">
    <div className="job-heading"><div>
      <strong>{sync?(job.chat_id?'Importazione Telegram':'Aggiornamento conversazioni'):p.stage==='statistics'?'Preparazione statistiche':'Analisi dei momenti'}</strong>
      <span>{chats.find(c=>c.id===job.chat_id)?.title||'Archivio'}</span>
    </div><span className={`job-status job-${job.status}`}>{status[job.status]||job.status}</span></div>
    {(job.status==='running'||job.status==='complete')&&<div className={`job-progress ${!total&&job.status==='running'?'indeterminate':''}`}><div style={{width:`${percent}%`}}/></div>}
    <div className="job-detail"><span>{description}</span><time>{date(job.updated_at||job.created_at,{day:'numeric',month:'short',hour:'2-digit',minute:'2-digit'})}</time></div>
    {failures.length>0&&<ul className="sync-errors">{failures.map(([id,reason])=><li key={id}><strong>{chats.find(c=>c.id===id)?.title||'Conversazione'}</strong> · {reason}</li>)}</ul>}
  </article>;
}
