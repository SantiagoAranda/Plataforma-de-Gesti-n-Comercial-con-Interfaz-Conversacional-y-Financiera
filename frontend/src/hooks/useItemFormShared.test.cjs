// F1.6-D: shared schedule UI in Mi Negocio over the F1.6-C contract (sharedSchedule on POST/PATCH /items).
const {test,afterEach}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),Module=require('node:module'),ts=require('typescript');
const {JSDOM}=require('jsdom');
const dom=new JSDOM('<html><body></body></html>',{url:'http://localhost'});
global.window=dom.window;global.document=dom.window.document;
Object.defineProperty(global,'navigator',{value:dom.window.navigator,configurable:true});
global.IS_REACT_ACT_ENVIRONMENT=true;
URL.createObjectURL=()=> 'blob:test';URL.revokeObjectURL=()=>{};
const originalLoad=Module._load,originalResolve=Module._resolveFilename;
let apiHandler;
Module._load=function(request,...args){
 if(request==='@/src/lib/api')return {api:(...a)=>apiHandler(...a)};
 if(request==='@/src/hooks/useTaxSettings')return {useTaxSettings:()=>({taxSettingsEnabled:true})};
 if(request==='@/src/lib/cache')return {invalidateCache(){},getInstantCache:()=>null,getCached:(_k,_t,loader)=>loader()};
 return originalLoad.call(this,request,...args);
};
Module._resolveFilename=function(request,...args){if(request.startsWith('@/'))request=path.join(__dirname,'../..',request.slice(2));return originalResolve.call(this,request,...args);};
require.extensions['.tsx']=require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,filename);
const React=require('react');
const {render,screen,fireEvent,act,cleanup,within}=require('@testing-library/react');
const {useItemForm}=require('./useItemForm.ts');
const {ItemFormContent}=require('../components/mi-negocio/ItemFormContent.tsx');
const {bundleOf,summarizeSharedChange}=require('../lib/sharedSchedule.ts');
afterEach(cleanup);

const MON=[{weekday:'MON',startMinute:480,endMinute:720}];
const svc=(id,name,extra={})=>({id,name,type:'SERVICE',price:30000,status:'ACTIVE',inventoryMode:'NONE',saleConcept:'SERVICES',requiresAppointment:true,durationMinutes:45,schedule:MON,scheduleGroupId:null,sharedSchedule:[],...extra});
const member=(s)=>({id:s.id,name:s.name,durationMinutes:s.durationMinutes,status:s.status});
const A=svc('svc-a','Alfa');
const B=svc('svc-b','Beta',{durationMinutes:90,schedule:[...MON,{weekday:'WED',startMinute:480,endMinute:600}]});
const C=svc('svc-c','Gamma',{scheduleGroupId:'g2'}),D=svc('svc-d','Delta',{scheduleGroupId:'g2'});
C.sharedSchedule=[member(D)];D.sharedSchedule=[member(C)];
const PRODUCT={...svc('prod-1','Producto'),type:'PRODUCT',requiresAppointment:false,durationMinutes:null,schedule:[]};
const NOAGENDA=svc('svc-n','Sin agenda',{requiresAppointment:false});
const X={id:'svc-x',name:'Archivado X',durationMinutes:30,status:'INACTIVE'};
const NOTE='Los servicios que comparten horario usan la misma agenda. Si un cliente reserva uno, ese espacio se bloquea para los demás. Cada servicio conserva su propia duración y precio.';
const LIST_URL='/items?status=ACTIVE&lightweight=true';
const grouped=(subject,others,gid='g1')=>({...subject,scheduleGroupId:gid,sharedSchedule:others.map(o=>o.status?member(o):o)});

/** Mock of the F1.6-C API: list, detail, writes (recorded); `fail` makes the next write throw. */
function server({list=[A,B,C,D,PRODUCT,NOAGENDA],detail={},fail=[]}={}){
 const s={calls:[],writes:[],list,detail,fail};
 apiHandler=async(url,options={})=>{
  // F1.7-B holiday block of the form (settings, upcoming holidays, exceptions): answered outside the recorded F1.6 calls.
  if(url==='/schedule/holiday-settings')return {policy:'NORMAL',windows:[]};
  if(url.endsWith('/holiday-settings'))return {policy:null,windows:[],inherited:{policy:'NORMAL',windows:[]},effective:{policy:'NORMAL',windows:[]}};
  if(url.startsWith('/schedule/holidays'))return {year:2026,holidays:[]};
  if(url.startsWith('/schedule/exceptions'))return [];
  s.calls.push({url,method:options.method??'GET'});
  if(options.method==='PATCH'||options.method==='POST'){
   const body=JSON.parse(options.body);s.writes.push({url,method:options.method,body});
   const error=s.fail.shift();if(error)throw Object.assign(new Error(error.message??'Conflict'),{status:error.status??409,details:error});
   const id=options.method==='POST'?'svc-new':url.split('/')[2];
   const ids=body.sharedSchedule?.itemIds;
   const saved={...(s.detail[id]??svc(id,body.name)),name:body.name,requiresAppointment:body.requiresAppointment};
   if(ids)Object.assign(saved,{scheduleGroupId:ids.length?'g-new':null,sharedSchedule:ids.map(i=>member([...s.list,X].find(x=>x.id===i)))});
   if(body.requiresAppointment===false)Object.assign(saved,{scheduleGroupId:null,sharedSchedule:[]});
   s.detail[id]=saved;return structuredClone(saved);
  }
  if(url===LIST_URL)return structuredClone(s.list);
  const id=decodeURIComponent(url.split('/')[2]);
  return structuredClone(s.detail[id]??s.list.find(i=>i.id===id));
 };
 return s;
}
function Harness({start,notices}){
 const form=useItemForm(()=>{},n=>notices.push(n));
 return React.createElement(React.Fragment,null,
  React.createElement('button',{onClick:()=>form.handleStartEdit(start)},'Abrir edición'),
  React.createElement('button',{onClick:()=>form.handleStartEdit(null)},'Abrir nuevo'),
  form.composerMode!=='closed'&&React.createElement(ItemFormContent,{...form.contentProps}),
  React.createElement('button',{onClick:form.handleSend},'Guardar prueba'));
}
async function open(start,opts){
 const s=server(opts);const notices=[];
 render(React.createElement(Harness,{start,notices}));
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:start?'Abrir edición':'Abrir nuevo'})));
 return {s,notices};
}
const tab=name=>screen.getByRole('button',{name});
async function shared(){await act(async()=>fireEvent.click(tab('Compartido')));await act(async()=>{});}
const box=name=>screen.getByRole('checkbox',{name:new RegExp('^'+name)});
const click=async el=>act(async()=>fireEvent.click(el));
const dialog=()=>screen.queryByRole('alertdialog');
const save=()=>click(screen.getByRole('button',{name:'Guardar prueba'}));
const confirm=label=>click(within(dialog()).getByRole('button',{name:label}));

test('1-2 tabs switch the view only: draft ranges, day off and duration survive and nothing is saved',async()=>{
 const {s}=await open(A);
 assert.equal(tab('Horario propio').getAttribute('aria-pressed'),'true');
 await click(screen.getByRole('button',{name:'Día libre'}));
 await shared();
 assert.equal(tab('Compartido').getAttribute('aria-pressed'),'true');
 assert.ok(screen.getByText(NOTE));
 assert.equal(screen.queryByRole('button',{name:'Copiar a todos los días'}),null);
 await click(tab('Horario propio'));
 assert.equal(screen.getByRole('button',{name:'Día libre'}).getAttribute('aria-pressed'),'true');
 await click(screen.getByRole('button',{name:'Día libre'}));
 assert.equal(screen.getByRole('button',{name:'Día libre'}).getAttribute('aria-pressed'),'false');
 assert.equal(s.writes.length,0);
});

test('3-4 independent services are selectable and existing groups are labelled',async()=>{
 await open(A);await shared();
 assert.ok(screen.getByText('Usar el horario de'));assert.ok(screen.getByText('3 disponibles'),'Beta, Gamma, Delta: no self, product or service without agenda');
 assert.ok(within(box('Beta').closest('label')).getByText('1 h 30 min por reserva'));
 assert.ok(within(box('Beta').closest('label')).getByText(/L, Mi/));
 assert.ok(within(box('Gamma').closest('label')).getByText('Comparte con Delta'));
 await click(box('Beta'));
 assert.equal(box('Beta').checked,true);assert.equal(dialog(),null);
 assert.ok(screen.getByText(/Alfa y Beta/));
});

test('5 and 11 joining a grouped service needs confirmation and sends the whole final composition',async()=>{
 const {s}=await open(A);await shared();
 await click(box('Gamma'));
 assert.ok(within(dialog()).getByText('Gamma comparte disponibilidad con Delta. Si continuás, los tres servicios compartirán la misma capacidad de atención.'));
 assert.equal(box('Gamma').checked,false);
 await confirm('Unir horarios');
 assert.equal(box('Gamma').checked,true);assert.equal(box('Delta').checked,true);
 await save();
 assert.equal(s.writes.length,0,'membership changes are reviewed before saving');
 assert.ok(within(dialog()).getByText('Alfa, Gamma y Delta'));
 await confirm('Guardar cambios');
 assert.deepEqual(s.writes[0].body.sharedSchedule,{itemIds:['svc-c','svc-d'],previousItemIds:[]});
});

test('6 cancelling a confirmation changes nothing',async()=>{
 const {s}=await open(A);await shared();
 await click(box('Gamma'));await confirm('Cancelar');
 assert.equal(dialog(),null);assert.equal(box('Gamma').checked,false);assert.equal(box('Delta').checked,false);
 await click(box('Beta'));await save();await confirm('Cancelar');
 assert.equal(s.writes.length,0);assert.equal(box('Beta').checked,true,'the draft stays');
});

test('7 unlinking one member of A+B+C keeps A with C and B on its own schedule',async()=>{
 const start=grouped(A,[B,C]);
 const {s}=await open(start,{list:[start,{...B,scheduleGroupId:'g1'},{...C,scheduleGroupId:'g1',sharedSchedule:[]}],detail:{'svc-a':start}});
 assert.equal(tab('Compartido').getAttribute('aria-pressed'),'true','a grouped service opens on its membership');
 await act(async()=>{});
 await click(box('Beta'));await save();
 const d=within(dialog());
 assert.ok(d.getByText('Beta'));assert.ok(d.getByText('Alfa y Gamma'));assert.ok(d.getByText('Beta vuelve a su horario propio.'));
 await confirm('Guardar cambios');
 assert.deepEqual(s.writes[0].body.sharedSchedule,{itemIds:['svc-c'],previousItemIds:['svc-b','svc-c']});
});

test('8 leaving a group of two returns this service to its own schedule',async()=>{
 const start=grouped(A,[B]);
 const {s}=await open(start,{list:[start,{...B,scheduleGroupId:'g1'}],detail:{'svc-a':start}});await act(async()=>{});
 await click(box('Beta'));await save();
 assert.ok(within(dialog()).getByText(/Alfa vuelve a su horario propio\./));
 await confirm('Guardar cambios');
 assert.deepEqual(s.writes[0].body.sharedSchedule,{itemIds:[],previousItemIds:['svc-b']});
});

test('9-10 archived members are shown; products, services without agenda and itself are not',async()=>{
 const start=grouped(A,[B,X]);
 await open(start,{detail:{'svc-a':start}});await act(async()=>{});
 assert.equal(box('Archivado X').checked,true);
 assert.ok(within(box('Archivado X').closest('label')).getByText('Archivado'));
 const names=screen.getAllByRole('checkbox').map(c=>c.closest('label').querySelector('span span').textContent);
 assert.deepEqual(names,['Archivado X','Beta','Delta','Gamma']);
});

test('11 creating a service links it in the same request with previousItemIds []',async()=>{
 const {s}=await open(null);
 await click(screen.getByRole('button',{name:'Servicio'}));
 fireEvent.change(screen.getByLabelText('Nombre'),{target:{value:'Nuevo corte'}});
 fireEvent.change(screen.getByLabelText('Precio'),{target:{value:'25000'}});
 await shared();await click(box('Beta'));await save();await confirm('Guardar cambios');
 assert.equal(s.writes[0].method,'POST');
 assert.deepEqual(s.writes[0].body.sharedSchedule,{itemIds:['svc-b'],previousItemIds:[]});
});

test('12 edits that do not change membership never send sharedSchedule',async()=>{
 const start=grouped(A,[B]);
 const {s}=await open(start,{detail:{'svc-a':start}});
 await click(tab('Horario propio'));
 assert.ok(screen.getByText(/Comparte disponibilidad con 1 servicio/));
 await save();
 assert.equal(dialog(),null);assert.equal('sharedSchedule' in s.writes[0].body,false);
});

test('13 INVALID_ITEMS keeps the draft and marks the rejected service',async()=>{
 const {s,notices}=await open(A,{fail:[{code:'SHARED_SCHEDULE_INVALID_ITEMS',status:400,invalidItemIds:['svc-b']}]});
 await shared();await click(box('Beta'));await save();await confirm('Guardar cambios');
 assert.equal(s.writes.length,1);assert.equal(notices.length,1);assert.match(notices[0].message,/ya no pueden compartir horario/);
 assert.equal(box('Beta').checked,true);
 assert.ok(within(box('Beta').closest('label')).getByText(/No puede compartir horario/));
});

test('14 PREVIEW_STALE refreshes membership, never retries and asks for confirmation again',async()=>{
 const {s,notices}=await open(A,{fail:[{code:'SHARED_SCHEDULE_PREVIEW_STALE',currentItemIds:['svc-b'],missingItemIds:[]}]});
 await shared();await click(box('Gamma'));await confirm('Unir horarios');
 // Meanwhile somebody linked Alfa with Beta.
 s.detail['svc-a']=grouped(A,[B]);s.list=[s.detail['svc-a'],{...B,scheduleGroupId:'g1',sharedSchedule:[member(A)]},C,D];
 await save();await confirm('Guardar cambios');
 assert.deepEqual(notices.map(n=>n.message),['La configuración de horarios compartidos cambió. Revisá los servicios antes de guardar.']);
 assert.equal(s.writes.length,1,'no automatic retry');
 assert.equal(box('Beta').checked,false,'Beta now is a current member the user did not keep');
 await save();
 assert.ok(dialog(),'confirmation is asked again');
 await confirm('Guardar cambios');
 assert.deepEqual(s.writes[1].body.sharedSchedule,{itemIds:['svc-c','svc-d'],previousItemIds:['svc-b']});
});

test('15 CONFLICT lists dates, services, times and the remaining count without touching bookings',async()=>{
 const conflict=i=>({date:'2026-12-14',a:{itemId:'svc-a',name:'Alfa',start:540+i,end:585+i},b:{itemId:'svc-b',name:'Beta',start:560,end:650}});
 const {s,notices}=await open(A,{fail:[{code:'SHARED_SCHEDULE_CONFLICT',total:12,conflicts:Array.from({length:10},(_,i)=>conflict(i))}]});
 await shared();await click(box('Beta'));await save();await confirm('Guardar cambios');
 const alert=screen.getByRole('alert');
 assert.ok(within(alert).getByText('No se pueden compartir estos servicios porque ya tienen reservas que se superponen.'));
 assert.equal(within(alert).getAllByRole('listitem').length,10);
 assert.match(within(alert).getAllByRole('listitem')[0].textContent,/14.*Alfa 9:00 a\. m\.–9:45 a\. m\. y Beta 9:20 a\. m\.–10:50 a\. m\./);
 assert.ok(within(alert).getByText('y 2 más (12 en total).'));
 assert.equal(notices.length,1);assert.equal(s.writes.length,1);
 assert.ok(s.calls.every(c=>!c.url.includes('reservation')));
});

test('16 a saved link is shown again when the service is reopened',async()=>{
 const {s}=await open(A);
 await shared();await click(box('Beta'));await save();await confirm('Guardar cambios');
 assert.equal(s.detail['svc-a'].sharedSchedule[0].id,'svc-b');
 cleanup();
 render(React.createElement(Harness,{start:A,notices:[]}));
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Abrir edición'})));await act(async()=>{});
 assert.equal(tab('Compartido').getAttribute('aria-pressed'),'true');assert.equal(box('Beta').checked,true);
});

test('17 turning the agenda off on a grouped service warns and lets the backend leave the group',async()=>{
 const start=grouped(A,[B]);
 const {s}=await open(start,{detail:{'svc-a':start}});
 await click(screen.getByRole('switch',{name:'Requiere agenda'}));
 assert.ok(screen.getByText('Al guardar sin agenda, este servicio dejará de compartir horario con Beta.'));
 assert.equal(screen.queryByRole('button',{name:'Compartido'}),null,'no group controls without agenda');
 await save();
 assert.equal(dialog(),null);
 assert.equal(s.writes[0].body.requiresAppointment,false);assert.equal('sharedSchedule' in s.writes[0].body,false);
});

test('18 candidates come only from the session list and do not leak between forms',async()=>{
 const {s}=await open(A);await shared();await click(box('Beta'));
 assert.equal(s.calls.filter(c=>c.url===LIST_URL).length,1);
 await act(async()=>fireEvent.click(screen.getByRole('button',{name:'Abrir edición'})));
 assert.equal(tab('Horario propio').getAttribute('aria-pressed'),'true');
 await shared();
 assert.equal(box('Beta').checked,false,'the previous draft is gone');
 assert.equal(s.calls.filter(c=>c.url===LIST_URL).length,2,'the list is fetched again for the new form');
});

test('info accordion starts closed, toggles repeatedly and never touches selection, API or submit',async()=>{
 const {s}=await open(A);await shared();await click(box('Beta'));
 const info=screen.getByRole('button',{name:'¿Cómo funcionan los horarios compartidos?'});
 const panel=document.getElementById(info.getAttribute('aria-controls'));
 assert.equal(info.getAttribute('type'),'button','a real button that never submits the form');
 assert.equal(info.getAttribute('aria-expanded'),'false');assert.equal(panel.getAttribute('aria-hidden'),'true');
 assert.equal(panel.textContent,NOTE);
 const calls=s.calls.length;
 for(const expanded of ['true','false','true','false','true']){
  await click(info);
  assert.equal(info.getAttribute('aria-expanded'),expanded);assert.equal(panel.getAttribute('aria-hidden'),expanded==='true'?'false':'true');
 }
 assert.equal(s.calls.length,calls,'no API call');assert.equal(s.writes.length,0);assert.equal(dialog(),null);
 assert.equal(box('Beta').checked,true);assert.equal(screen.getAllByRole('checkbox').filter(c=>c.checked).length,1);
});

test('helpers: foreign groups move as a whole, own members one by one; leaving members keep sharing when 2+',()=>{
 const list=[A,B,C,D];
 assert.deepEqual(bundleOf('svc-c',list,'svc-a',[]),['svc-c','svc-d']);
 assert.deepEqual(bundleOf('svc-c',list,'svc-a',['svc-c','svc-d']),['svc-c']);
 assert.equal(summarizeSharedChange(['b','c'],[]).leavingTogether,true);
 assert.equal(summarizeSharedChange(['b','c'],['c']).leavingTogether,false);
});
