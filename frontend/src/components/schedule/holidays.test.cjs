// F1.7-B: holiday UI of the service form over the F1.7-A /schedule API (policy, cards, special schedule, calendar).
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
const redirects=[];
const toasts=[];
const toast=Object.assign((m)=>toasts.push({type:'blank',m}),{success:(m,o)=>toasts.push({type:'success',m,id:o?.id}),error:(m,o)=>toasts.push({type:'error',m,id:o?.id})});
Module._load=function(request,...args){
 if(request==='@/src/lib/api')return {api:(...a)=>apiHandler(...a)};
 if(request==='next/navigation')return {redirect:(u)=>redirects.push(u)};
 if(request==='react-hot-toast')return {__esModule:true,default:toast,toast};
 if(request==='@/src/hooks/useTaxSettings')return {useTaxSettings:()=>({taxSettingsEnabled:true})};
 if(request==='@/src/lib/cache')return {invalidateCache(){},getInstantCache:()=>null,getCached:(_k,_t,loader)=>loader()};
 return originalLoad.call(this,request,...args);
};
Module._resolveFilename=function(request,...args){if(request.startsWith('@/'))request=path.join(__dirname,'../../..',request.slice(2));return originalResolve.call(this,request,...args);};
require.extensions['.tsx']=require.extensions['.ts']=(module,filename)=>module._compile(ts.transpileModule(fs.readFileSync(filename,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,jsx:ts.JsxEmit.ReactJSX,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,filename);
const React=require('react');
const {render,screen,fireEvent,act,cleanup,within}=require('@testing-library/react');
const {useItemForm}=require('../../hooks/useItemForm.ts');
const {ItemFormContent}=require('../mi-negocio/ItemFormContent.tsx');
const H=require('../../lib/holidays.ts');
afterEach(()=>{cleanup();toasts.length=0;redirects.length=0;});

const Y=H.businessYear();
const HOLIDAYS={[Y]:[{date:`${Y}-01-01`,name:'Año Nuevo'},{date:`${Y}-12-25`,name:'Navidad'}],[Y+1]:[{date:`${Y+1}-01-01`,name:'Año Nuevo'},{date:`${Y+1}-01-11`,name:'Día de los Reyes Magos'}]};
const MON=[{weekday:'MON',startMinute:480,endMinute:720}];
const svc=(id,name,extra={})=>({id,name,type:'SERVICE',price:30000,status:'ACTIVE',inventoryMode:'NONE',saleConcept:'SERVICES',requiresAppointment:true,durationMinutes:45,schedule:MON,scheduleGroupId:null,sharedSchedule:[],...extra});
const A=svc('svc-a','Corte'),B=svc('svc-b','Barba');
const conflict=(total,n=1)=>Object.assign(new Error('Conflict'),{status:409,details:{code:'SCHEDULE_CHANGE_AFFECTS_RESERVATIONS',total,
 reservations:Array.from({length:n},(_,i)=>({id:`r${i}`,itemId:'svc-a',itemName:'Corte',date:`${Y+1}-01-11`,startMinute:540,endMinute:585,status:'CONFIRMED'}))}});

/** In-memory F1.7-A API. `fail` throws on the next matching write; `hold` keeps the next write pending. */
function server({business={policy:'NORMAL',windows:[]},items={},exceptions=[],list=[A,B],fail=[],failGet=[]}={}){
 const s={calls:[],business,items,exceptions:structuredClone(exceptions),fail,failGet,hold:null,list,detail:{}};
 apiHandler=async(url,options={})=>{
  const method=options.method??'GET',body=options.body?JSON.parse(options.body):undefined;
  s.calls.push({url,method,body});
  if(method==='GET'){const i=s.failGet.findIndex(f=>url.startsWith(f.url));if(i>=0)throw s.failGet.splice(i,1)[0].error;}
  else{
   if(s.hold){const h=s.hold;s.hold=null;await h;}
   const i=s.fail.findIndex(f=>f.method===method);if(i>=0)throw s.fail.splice(i,1)[0].error;
  }
  const [p,q]=url.split('?');const parts=p.split('/');
  if(p==='/schedule/holiday-settings'){if(method==='PUT')s.business={policy:body.policy,windows:body.windows??[]};return structuredClone(s.business);}
  if(p.startsWith('/schedule/items/')){
   const id=decodeURIComponent(parts[3]);
   if(method==='PUT')s.items[id]=body.policy?{policy:body.policy,windows:body.windows??[]}:undefined;
   const own=s.items[id];
   return structuredClone({policy:own?.policy??null,windows:own?.windows??[],inherited:s.business,effective:own??s.business});
  }
  if(p==='/schedule/holidays'){const year=Number(new URLSearchParams(q).get('year'));return {year,holidays:structuredClone(HOLIDAYS[year]??[])};}
  if(p==='/schedule/exceptions'){
   if(method==='POST'){const ex={id:`ex-new-${s.exceptions.length}`,itemId:body.itemId??null,windows:[],...body};s.exceptions.push(ex);return structuredClone(ex);}
   const qs=new URLSearchParams(q??''),from=qs.get('from')??'',item=qs.get('itemId');
   return structuredClone(s.exceptions.filter(e=>e.date>=from&&(!item||e.itemId===null||e.itemId===item)));
  }
  if(p.startsWith('/schedule/exceptions/')){
   const id=parts[3],ex=s.exceptions.find(e=>e.id===id);
   if(method==='DELETE'){s.exceptions=s.exceptions.filter(e=>e.id!==id);return {id,deleted:true};}
   Object.assign(ex,{windows:[]},body);return structuredClone(ex);
  }
  if(p==='/items'&&q==='status=ACTIVE&lightweight=true')return structuredClone(s.list);
  if(p==='/items'&&method==='POST'){const {id:_c,...rest}=body;s.detail['svc-new']={...rest,id:'svc-new',status:'ACTIVE',images:[],scheduleGroupId:null,sharedSchedule:[]};return structuredClone(s.detail['svc-new']);}
  if(p.startsWith('/items/')){const id=decodeURIComponent(parts[2]);
   if(method==='PATCH'){s.detail[id]={...(s.detail[id]??s.list.find(i=>i.id===id)),...body};return structuredClone(s.detail[id]);}
   return structuredClone(s.detail[id]??s.list.find(i=>i.id===id));}
  throw new Error('unexpected '+method+' '+url);
 };
 return s;
}
const settle=()=>act(async()=>{for(let i=0;i<5;i++)await new Promise(r=>setTimeout(r,0));});
const click=async el=>{await act(async()=>fireEvent.click(el));await settle();};
const btn=(name,root=screen)=>root.getByRole('button',{name});
const pressed=name=>btn(name).getAttribute('aria-pressed');
const writes=(s,re)=>s.calls.filter(c=>c.method!=='GET'&&(!re||re.test(c.url)));
const franja=(n)=>screen.getByRole('group',{name:`Franja ${n}`});

test('12 Colombian dates: civil keys never shift with the time zone and the year is Bogotá’s',()=>{
 assert.match(H.formatDateKey('2026-07-13'),/^lunes,? 13 de julio$/);
 assert.match(H.formatDateKey('2026-01-01',{weekday:'long'}),/jueves/);
 assert.equal(H.businessYear(new Date('2027-01-01T03:00:00Z')),2026,'still December 31 in Bogotá');
 assert.equal(H.businessToday(new Date('2026-12-08T04:59:00Z')),'2026-12-07');
 assert.equal(H.minuteText(0),'12:00 a. m.');assert.equal(H.minuteText(780),'1:00 p. m.');
});


/* --- Mi Negocio service form (new and existing): «Festivos» block, cards and the holiday schedule --- */
function Harness({start,notices}){
 const form=useItemForm(()=>{},n=>notices.push(n));
 return React.createElement(React.Fragment,null,
  React.createElement('button',{onClick:()=>form.handleStartEdit(start)},'Abrir edición'),
  form.composerMode!=='closed'&&React.createElement(ItemFormContent,{...form.contentProps}),
  React.createElement('button',{onClick:form.handleSend},'Guardar prueba'),
  React.createElement('button',{onClick:form.handleToggleComposer},'Cerrar prueba'));
}
async function reopen(start){const notices=[];render(React.createElement(Harness,{start,notices}));await click(btn('Abrir edición'));return notices;}
async function openForm(start,opts){const s=server(opts);const notices=await reopen(start);return {s,notices};}
async function openNew(opts){
 const s=server(opts);const notices=await reopen(null);await click(btn('Servicio'));
 await act(async()=>{fireEvent.change(screen.getByLabelText('Nombre'),{target:{value:'Masaje'}});fireEvent.change(screen.getByLabelText('Precio'),{target:{value:'50000'}});});
 return {s,notices};
}
const festivos=()=>screen.getByRole('region',{name:'Festivos'});
const inF=name=>within(festivos()).getByRole('button',{name});
const card=re=>within(festivos()).getByRole('button',{name:re});
const label=re=>card(re).getAttribute('aria-label');
const editor=()=>screen.queryByRole('group',{name:'Horario de festivos'});
const REYES=`${Y+1}-01-11`,ANIO=`${Y+1}-01-01`; // Reyes is a Monday (open in A's week), Año Nuevo a Friday (closed)
const member=s=>({id:s.id,name:s.name,durationMinutes:s.durationMinutes,status:s.status});
const DAYS=['Lunes','Martes','Miércoles','Jueves','Viernes','Sábado','Domingo'];
const chips=()=>DAYS.map(d=>screen.getByRole('button',{name:new RegExp(`^${d},`)}));

test('1 and 3 Nuevo Servicio shows the whole block from the business policy and never calls item endpoints without an id',async()=>{
 const {s}=await openNew({business:{policy:'SPECIAL',windows:[{startMinute:540,endMinute:720}]}});
 assert.ok(!/Guardá el servicio/.test(festivos().textContent));
 assert.equal(within(festivos()).getByRole('heading',{level:3}).textContent,'Festivos');
 assert.ok(inF('Calendario Colombia'));
 assert.equal(inF('Especial').getAttribute('aria-pressed'),'true');
 assert.ok(within(festivos()).getByText('Los festivos usan un horario propio, distinto al de la semana.'));
 assert.ok(inF('Editar horario de festivos'));
 assert.ok(within(festivos()).getByRole('list',{name:'Próximos festivos'}));
 assert.match(label(/^Día de los Reyes Magos,/),/: Abierto\. Tocar para cerrar este día$/);
 assert.ok(!s.calls.some(c=>c.url.startsWith('/schedule/items/')),'no request with a missing id');
 assert.equal(writes(s).length,0,'opening the form is not a personalization');
});

test('2, 3 and 4 Editar Servicio: three policies with the approved compact texts, no personalization toggle',async()=>{
 const {s}=await openForm(A);
 assert.ok(within(festivos()).getByRole('list',{name:'Próximos festivos'}));
 assert.equal(within(festivos()).queryByRole('switch'),null);
 assert.ok(!/Usar configuración del negocio|Personalizar|Usa la configuración del negocio/.test(festivos().textContent));
 assert.ok(within(festivos()).getByRole('group',{name:'Atención en festivos'}));
 assert.equal(inF('Normal').getAttribute('aria-pressed'),'true');
 const texts={'No atiendo':'En festivos no se podrán reservar turnos.','Normal':'En festivos se usa el horario del día de la semana en que caiga.','Especial':'Los festivos usan un horario propio, distinto al de la semana.'};
 for(const [name,text] of Object.entries(texts)){
  await click(inF(name));
  const hint=within(festivos()).getByText(text);
  assert.ok(hint.className.includes('text-[11px]'),'compact, wraps instead of truncating');assert.ok(!hint.className.includes('truncate'));
  assert.equal(!!within(festivos()).queryByRole('button',{name:'Editar horario de festivos'}),name==='Especial',name);
 }
 await click(inF('Normal'));
 assert.ok(within(festivos()).getByText('Sin cambios'),'back to the inherited value: still inheriting, nothing pinned');
 await click(inF('No atiendo'));await click(inF('Guardar festivos'));
 assert.deepEqual(writes(s),[{url:'/schedule/items/svc-a/holiday-settings',method:'PUT',body:{policy:'CLOSED'}}]);
});

test('5, 6, 7 and 8 tapping a card toggles an exception in the draft: no modal, no form, and a second tap restores it',async()=>{
 const {s}=await openForm(A);
 assert.match(label(/^Día de los Reyes Magos,/),/: Abierto\. Tocar para cerrar este día$/);
 await click(card(/^Día de los Reyes Magos,/));
 assert.equal(screen.queryByRole('dialog'),null);assert.equal(screen.queryByRole('alertdialog'),null);
 assert.equal(screen.queryByLabelText('Fecha'),null);assert.equal(screen.queryByLabelText(/Motivo/),null);assert.equal(screen.queryByText('Alcance'),null);
 assert.match(label(/^Día de los Reyes Magos,/),/: Cerrado · excepción de este servicio, sin guardar\. Tocar para volver al horario habitual$/);
 assert.equal(card(/^Día de los Reyes Magos,/).getAttribute('aria-pressed'),'true');
 assert.ok(within(festivos()).getByText('Cambios de festivos sin guardar'));
 await click(card(/^Día de los Reyes Magos,/));
 assert.match(label(/^Día de los Reyes Magos,/),/: Abierto\. Tocar para cerrar este día$/);
 assert.ok(within(festivos()).getByText('Sin cambios'));
 // Año Nuevo falls on a Friday, a day off: opening needs real hours, none are invented.
 await click(card(/^Año Nuevo,/));
 const note=within(festivos()).getByRole('status');
 assert.equal(note.textContent,'Para atender este día, configurá su horario semanal o un horario especial de festivos.');
 assert.ok(!/red-|amber-/.test(note.className),'informative, not an error');assert.equal(within(festivos()).queryByRole('alert'),null);
 assert.match(label(/^Año Nuevo,/),/: Cerrado\. Tocar para abrir este día$/);
 assert.equal(writes(s).length,0);
});

test('8 and 10 saved exceptions: removing restores the habitual state; «Guardar festivos» persists every card change',async()=>{
 const EXS={id:'ex-s',itemId:'svc-a',date:ANIO,closed:false,windows:[{startMinute:600,endMinute:720}],reason:'Brunch'};
 const EXB={id:'ex-b',itemId:null,date:REYES,closed:true,windows:[],reason:null};
 const {s}=await openForm(A,{exceptions:[EXS,EXB]});
 assert.match(label(/^Año Nuevo,/),/: Abierto · excepción de este servicio\. Tocar para volver al horario habitual$/);
 assert.match(label(/^Día de los Reyes Magos,/),/: Cerrado · excepción de todo el negocio\. Tocar para abrir este día$/);
 await click(card(/^Año Nuevo,/));
 assert.match(label(/^Año Nuevo,/),/: Cerrado, sin guardar\. Tocar para restaurar la excepción guardada$/,'back to its Friday (closed)');
 await click(card(/^Día de los Reyes Magos,/));
 assert.match(label(/^Día de los Reyes Magos,/),/: Abierto · excepción de este servicio, sin guardar/,'opens over the business closure with the Monday hours');
 await click(inF('Guardar festivos'));
 assert.deepEqual(writes(s),[
  {url:'/schedule/exceptions/ex-s',method:'DELETE',body:undefined},
  {url:'/schedule/exceptions',method:'POST',body:{itemId:'svc-a',date:REYES,closed:false,windows:[{startMinute:480,endMinute:720}],reason:null}}]);
 assert.ok(within(festivos()).getByText('Sin cambios'));
 assert.match(label(/^Año Nuevo,/),/: Cerrado\. Tocar para abrir este día$/);
 assert.match(label(/^Día de los Reyes Magos,/),/: Abierto · excepción de este servicio\. Tocar para volver al horario habitual$/);
 cleanup();await reopen(A);
 assert.match(label(/^Día de los Reyes Magos,/),/Abierto · excepción de este servicio\./,'persisted after reopening');
 assert.ok(s.exceptions.some(e=>e.id==='ex-b'),'the business exception is never touched');
});

test('11 creating a service saves the item, then its holiday policy and card exceptions with the new id',async()=>{
 const {s,notices}=await openNew();
 await click(inF('No atiendo'));
 await click(card(/^Día de los Reyes Magos,/));
 assert.match(label(/^Día de los Reyes Magos,/),/Abierto · excepción de este servicio, sin guardar/);
 assert.ok(!/se guardarán al crear/.test(festivos().textContent),'no orange notice: the draft is saved after creating');
 assert.equal(within(festivos()).queryByRole('button',{name:'Guardar festivos'}),null);
 await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>`${w.method} ${w.url}`),['POST /items','PUT /schedule/items/svc-new/holiday-settings','POST /schedule/exceptions']);
 assert.deepEqual(writes(s)[1].body,{policy:'CLOSED'});
 assert.deepEqual(writes(s)[2].body,{itemId:'svc-new',date:REYES,closed:false,windows:[{startMinute:480,endMinute:720}],reason:null});
 assert.deepEqual(notices.at(-1),{message:'Item creado',type:'success'});
});

test('11b creating a service without touching its holidays keeps it inheriting: only the item is sent',async()=>{
 const {s,notices}=await openNew();
 await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>`${w.method} ${w.url}`),['POST /items']);
 assert.deepEqual(notices.at(-1),{message:'Item creado',type:'success'});
});

test('12 a holiday failure after creating is reported, never folded into success, and can be retried',async()=>{
 const {s,notices}=await openNew({fail:[{method:'PUT',error:Object.assign(new Error('boom'),{status:500})}]});
 await click(inF('No atiendo'));await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>`${w.method} ${w.url}`),['POST /items','PUT /schedule/items/svc-new/holiday-settings']);
 assert.equal(notices.at(-1).type,'error');
 assert.match(notices.at(-1).message,/^Servicio creado\. Sus festivos no se guardaron \(No pudimos guardar los festivos/);
 assert.equal(inF('No atiendo').getAttribute('aria-pressed'),'true','the draft is kept');
 assert.ok(within(festivos()).getByText('Cambios de festivos sin guardar'));
 await click(inF('Guardar festivos'));
 assert.deepEqual(writes(s).at(-1),{url:'/schedule/items/svc-new/holiday-settings',method:'PUT',body:{policy:'CLOSED'}});
 assert.equal(s.detail['svc-new'].name,'Masaje');assert.equal(writes(s).filter(w=>w.url==='/items').length,1,'never a second service');
});

test('12b an invalid special schedule blocks creating before anything is sent',async()=>{
 const {s,notices}=await openNew();
 await click(inF('Especial'));
 await click(btn('Guardar prueba'));
 assert.equal(writes(s).length,0);
 assert.match(notices.at(-1).message,/Revisá el horario de festivos: Agregá al menos una franja horaria\./);
});

test('13, 14, 15 and 19 the holiday schedule opens inside «Horario de atención» with the seven days kept',async()=>{
 const {s}=await openForm(A);
 assert.equal(screen.queryByRole('button',{name:'Festivos, horario especial'}),null,'only with Especial');
 await click(inF('Especial'));
 assert.ok(inF('Editar horario de festivos').className.split(' ').includes('w-full'),'a full row of the section');
 await click(inF('Editar horario de festivos'));
 assert.equal(chips().length,7,'LU–DO stay');
 assert.equal(btn('Festivos, horario especial').getAttribute('aria-pressed'),'true');
 assert.ok(chips().every(c=>c.getAttribute('aria-pressed')==='false'));
 assert.equal(document.activeElement.id,'holiday-editor-title');
 assert.ok(btn('Compartido'),'Horario propio | Compartido is kept');
 assert.ok(!/Un mismo horario para todos los festivos/.test(document.body.textContent));
 await click(btn('+ Agregar franja'));await click(btn('+ Agregar franja'));
 chips()[1].focus();await click(chips()[1]);
 assert.equal(editor(),null);assert.equal(chips()[1].getAttribute('aria-pressed'),'true');
 assert.equal(document.activeElement,chips()[1],'focus stays on the chosen day');
 assert.ok(screen.getByText('Día libre',{selector:'p'}),'Martes, an ordinary day off, untouched');
 await click(btn('Festivos, horario especial'));
 assert.ok(franja(1)&&franja(2),'holiday draft kept across views');
 await click(btn('Volver al horario semanal'));
 assert.equal(document.activeElement,inF('Editar horario de festivos'));
 assert.equal(writes(s).length,0,'switching views never saves');
 await click(inF('Guardar festivos'));
 await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s)[0].body,{policy:'SPECIAL',windows:[{startMinute:540,endMinute:720},{startMinute:780,endMinute:960}]});
 assert.deepEqual(writes(s)[1].body.schedule,[{weekday:'MON',startMinute:480,endMinute:720}],'ordinary days untouched');
 assert.ok(!('policy' in writes(s)[1].body));
});

test('8, 9 and 16 Calendario Colombia: read-only year view inside the form, back without losing the draft',async()=>{
 const {s}=await openForm(A);
 await act(async()=>fireEvent.change(screen.getByLabelText('Nombre'),{target:{value:'Corte premium'}}));
 await click(inF('No atiendo'));await click(card(/^Día de los Reyes Magos,/));
 await click(inF('Calendario Colombia'));
 const list=within(festivos()).getByRole('list',{name:`Festivos de ${Y}`});
 assert.deepEqual(within(list).getAllByRole('listitem').map(li=>li.textContent),['ene1Año Nuevojueves','dic25Navidadviernes']);
 assert.equal(document.activeElement.textContent,'Festivos de Colombia');
 for(const name of ['No atiendo','Normal','Especial','Guardar festivos','Editar horario de festivos'])assert.equal(within(festivos()).queryByRole('button',{name}),null,`no ${name} in the read-only view`);
 assert.equal(within(festivos()).queryByRole('list',{name:'Próximos festivos'}),null);
 await click(inF('Año siguiente'));
 assert.ok(within(festivos()).getByRole('list',{name:`Festivos de ${Y+1}`}));assert.ok(within(festivos()).getByText('Día de los Reyes Magos'));
 await click(inF('Volver al formulario'));
 assert.equal(screen.getByLabelText('Nombre').value,'Corte premium');
 assert.equal(inF('No atiendo').getAttribute('aria-pressed'),'true');
 assert.match(label(/^Día de los Reyes Magos,/),/sin guardar/);
 assert.equal(document.activeElement,inF('Calendario Colombia'));
 assert.equal(writes(s).length,0);assert.ok(!s.calls.some(c=>c.url.includes('configuracion')));
 cleanup();
 const n=await openNew();await click(inF('Calendario Colombia'));
 assert.ok(within(festivos()).getByRole('list',{name:`Festivos de ${Y}`}),'also from Nuevo Servicio');
 await click(inF('Volver al formulario'));assert.equal(screen.getByLabelText('Nombre').value,'Masaje');assert.equal(writes(n.s).length,0);
});

test('6 and 7 the old admin page is gone: Configuración has no Festivos card and the route redirects to Mi Negocio',()=>{
 const appDir=path.join(__dirname,'../../../app/(app)/configuracion');
 assert.ok(!/festivos/i.test(fs.readFileSync(path.join(appDir,'page.tsx'),'utf8')));
 const page=require(path.join(appDir,'festivos/page.tsx')).default;
 page();assert.deepEqual(redirects,['/mi-negocio']);
 assert.ok(!fs.existsSync(path.join(__dirname,'BusinessHolidaySettings.tsx')));
});

test('17 and 20 a 409 keeps the draft and lists the reservations once; repeated clicks send one request',async()=>{
 const {s}=await openForm(A,{fail:[{method:'POST',error:conflict(2,1)}]});
 await click(card(/^Día de los Reyes Magos,/));
 await click(inF('Guardar festivos'));
 assert.ok(within(festivos()).getByRole('alert',{name:'No se puede aplicar este cambio porque afecta reservas existentes.'}));
 assert.match(label(/^Día de los Reyes Magos,/),/sin guardar/);assert.equal(toasts.length,1);
 let release;s.hold=new Promise(r=>release=r);
 const save=inF('Guardar festivos');
 await act(async()=>{fireEvent.click(save);fireEvent.click(save);fireEvent.click(save);});
 await act(async()=>release());await settle();
 assert.equal(writes(s).length,2,'one failed + one retried by the user');
 assert.ok(within(festivos()).getByText('Sin cambios'));
});

test('18 shared schedules: holidays are own, the editor sits below the group and membership is never sent',async()=>{
 const A2={...A,scheduleGroupId:'g1',sharedSchedule:[member(B)]};
 const {s}=await openForm(A2,{list:[A2,{...B,scheduleGroupId:'g1',sharedSchedule:[member(A)]}]});
 assert.ok(within(festivos()).getByText(/sus festivos son propios/));
 const before=btn('Compartido').getAttribute('aria-pressed');
 await click(inF('Especial'));await click(inF('Editar horario de festivos'));await click(btn('+ Agregar franja'));
 assert.ok(btn('Compartido'));
 await click(within(editor()).getByRole('button',{name:'Guardar festivos'}));
 await click(btn('Volver al horario semanal'));
 assert.equal(btn('Compartido').getAttribute('aria-pressed'),before);
 await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>w.url),['/schedule/items/svc-a/holiday-settings','/items/svc-a']);
 assert.ok(!('sharedSchedule' in writes(s)[1].body));
});

test('19 keyboard: cards are buttons in tab order that toggle with Enter/Space semantics and expose aria-pressed',async()=>{
 await openForm(A);
 const c=card(/^Día de los Reyes Magos,/);
 assert.equal(c.tagName,'BUTTON');assert.equal(c.type,'button');assert.notEqual(c.tabIndex,-1);
 c.focus();await click(c);
 assert.equal(document.activeElement,card(/^Día de los Reyes Magos,/),'focus stays on the card');
 assert.equal(card(/^Día de los Reyes Magos,/).getAttribute('aria-pressed'),'true');
 assert.equal(inF('Calendario Colombia').tagName,'BUTTON','the calendar opens in place, by keyboard too');
});

test('status and toggle rules: precedence and real hours only',()=>{
 const st=H.holidayCardStatus,t=H.cardToggleTarget;
 const EXS={id:'s',itemId:'x',date:ANIO,closed:false,windows:[{startMinute:600,endMinute:720}],reason:null};
 assert.deepEqual(st({policy:'SPECIAL',windows:[]},{},true),{open:false,label:'Cerrado',exception:null});
 assert.deepEqual(st({policy:'NORMAL',windows:[]},{},null),{open:null,label:'Horario habitual',exception:null});
 assert.deepEqual(st({policy:'CLOSED',windows:[]},{service:EXS,business:{...EXS,closed:true}},false),{open:true,label:'Abierto · excepción',exception:'service'});
 assert.deepEqual(t(true,null),{closed:true,windows:[]});assert.deepEqual(t(null,null),{closed:true,windows:[]});
 assert.equal(t(false,[]),null);assert.equal(t(false,null),null);
 assert.equal(t(false,[{startMinute:600,endMinute:540}]),null,'invalid hours are never sent');
 assert.deepEqual(t(false,[{startMinute:780,endMinute:900},{startMinute:480,endMinute:720}]),{closed:false,windows:[{startMinute:480,endMinute:720},{startMinute:780,endMinute:900}]});
});

test('loading and error states of the block and of the upcoming holidays, with retry',async()=>{
 const s=server({failGet:[{url:'/schedule/items/',error:new Error('x')},{url:'/schedule/holidays',error:new Error('x')}]});
 await reopen(A);
 assert.ok(within(festivos()).getByText('No pudimos cargar los festivos.'));
 await click(inF('Reintentar'));
 assert.ok(within(festivos()).getByText('No pudimos cargar los próximos festivos.'));
 await click(inF('Reintentar'));
 assert.ok(card(/^Año Nuevo,/));assert.equal(writes(s).length,0);
});

test('a commercial edit of the service never touches its holidays',async()=>{
 const {s,notices}=await openForm(A);
 await act(async()=>fireEvent.change(screen.getByLabelText('Nombre'),{target:{value:'Corte premium'}}));
 await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>w.url),['/items/svc-a']);
 assert.ok(notices.every(n=>n.type!=='error'));
});

test('editing: saving only the item keeps the form open with the unsaved holiday draft (F1.7-C D1)',async()=>{
 const {s,notices}=await openForm(A);
 await click(card(/^Día de los Reyes Magos,/));await click(btn('Guardar prueba'));
 assert.deepEqual(writes(s).map(w=>w.url),['/items/svc-a']);
 assert.equal(notices.at(-1).type,'error');
 assert.match(notices.at(-1).message,/^Item actualizado\. Los festivos siguen sin guardar/);
 assert.match(label(/^Día de los Reyes Magos,/),/sin guardar/,'the draft survives the item save');
 await click(inF('Guardar festivos'));
 assert.deepEqual(writes(s).at(-1),{url:'/schedule/exceptions',method:'POST',body:{itemId:'svc-a',date:REYES,closed:true,reason:null}});
});

test('editing: closing with an unsaved holiday draft is refused until it is saved or discarded (F1.7-C D2)',async()=>{
 const {notices}=await openForm(A);
 await click(card(/^Día de los Reyes Magos,/));await click(btn('Cerrar prueba'));
 assert.ok(screen.queryByRole('region',{name:'Festivos'}),'the form stays open');
 assert.match(notices.at(-1).message,/cambios de festivos sin guardar/);
 await click(inF('Descartar'));await click(btn('Cerrar prueba'));
 assert.equal(screen.queryByRole('region',{name:'Festivos'}),null,'closes once nothing is pending');
 // Without holiday changes the form closes at once, with no notice.
 const n=notices.length;await click(btn('Abrir edición'));await click(btn('Cerrar prueba'));
 assert.equal(screen.queryByRole('region',{name:'Festivos'}),null);assert.equal(notices.length,n);
});

test('a network failure is never shown raw (F1.7-C D3)',()=>{
 assert.equal(H.holidayErrorMessage(new TypeError('Failed to fetch'),'No pudimos guardar los festivos.'),'No pudimos guardar los festivos.');
 assert.equal(H.holidayErrorMessage(Object.assign(new Error('Servicio no encontrado'),{status:404}),'x'),'El elemento ya no existe. Actualizá la página.');
 assert.equal(H.holidayErrorMessage(Object.assign(new Error('El año no es válido.'),{status:400}),'x'),'El año no es válido.');
});

test('services without agenda and products show no holiday controls and make no holiday calls',async()=>{
 const NOAGENDA=svc('svc-n','Sin agenda',{requiresAppointment:false});
 const PRODUCT={...svc('prod-1','Producto'),type:'PRODUCT',requiresAppointment:false,durationMinutes:null,schedule:[]};
 for(const item of [NOAGENDA,PRODUCT]){
  const {s}=await openForm(item,{list:[A,NOAGENDA,PRODUCT]});
  assert.equal(screen.queryByRole('region',{name:'Festivos'}),null,item.name);
  assert.ok(!s.calls.some(c=>c.url.startsWith('/schedule/')),item.name);
  cleanup();
 }
});
