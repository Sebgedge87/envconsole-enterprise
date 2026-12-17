import { Button, Input, Popover, PopoverSurface, PopoverTrigger } from "@fluentui/react-components";
import { ArrowSwap20Regular, Checkmark16Regular, ChevronDown16Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, remembered, type Me } from "./api.js";
import { ActionDialog } from "./dialog.js";
import { State, useAction, useData } from "./pages.js";

interface Props {me:Me; value:string; onChange:(id:string)=>void}
/** The tenant switcher in the top bar: a compact button that opens a searchable drop-down. */
export function ClientSwitcher({me,value,onChange}: Readonly<Props>) {
  const [open,show]=useState(false);
  const selected=me.clients.find(c=>c.id===value);
  const name=selected?.name??"All clients";
  return <>
    <Popover open={open} onOpenChange={(_,d)=>show(d.open)} positioning="below-end" trapFocus>
      <PopoverTrigger disableButtonEnhancement>
        <button type="button" className="tenantbtn" aria-haspopup="dialog" aria-expanded={open} aria-label={"Switch tenant. "+name} title="Switch tenant">
          <ArrowSwap20Regular aria-hidden="true"/><span className="tenant-name">{name}</span><ChevronDown16Regular aria-hidden="true" className="chev"/>
        </button>
      </PopoverTrigger>
      <PopoverSurface className="tenant-pop" aria-label="Switch tenant">
        <ClientList me={me} value={value} onChange={id=>{show(false);if(id!==value) onChange(id);}} close={()=>show(false)}/>
      </PopoverSurface>
    </Popover>
  </>;
}

/** The searchable list inside the tenant drop-down: recent clients first. */
function ClientList({me,value,onChange,close}:Props & {close:()=>void}) {
  const [search,set]=useState("");
  let recent:string[]=[];
  try {
    const ids=JSON.parse(remembered("ece.recentClients")??"[]");
    if(Array.isArray(ids)) recent=ids.slice(0,5);
  } catch { /* Ignore damaged preferences. */ }
  const query=search.toLowerCase().trim();
  const clients=me.clients.filter(c=>[c.name,c.id,c.tenantId].some(v=>v?.toLowerCase().includes(query)));
  const rank=(id:string)=>recent.includes(id)?recent.indexOf(id):6;
  clients.sort((a,b)=>rank(a.id)-rank(b.id)||a.name.localeCompare(b.name));
  const row=(id:string,label:string,sub?:string)=><button key={id||"all"} type="button" role="menuitemradio" aria-checked={value===id}
    className={"tenant-option"+(value===id?" on":"")} onClick={()=>onChange(id)}>
    <span className="tick" aria-hidden="true">{value===id&&<Checkmark16Regular/>}</span>
    <span><strong>{label}</strong>{sub&&<small>{sub}</small>}</span>
  </button>;
  return <div className="tenant-list">
    <Input autoFocus type="search" size="small" contentBefore={<Search20Regular/>} aria-label="Search clients and tenants"
      placeholder="Client name or tenant ID" value={search} onChange={(_,d)=>set(d.value)}
      onKeyDown={e=>{if(e.key==="Enter"&&clients.length===1)onChange(clients[0]!.id);}}/>
    <div className="tenant-options" role="menu" aria-label="Clients">
      {!query && row("","All clients")}
      {clients.map(c=>row(c.id,c.name+(c.isTest?" (test)":""),(recent.includes(c.id)&&value!==c.id?"Recent · ":"")+(c.tenantId??c.id)))}
      {!clients.length && <p className="tile-sub">No matching client. Try a different name or tenant ID.</p>}
    </div>
    {me.menu.some(p=>p.route==="#/admin/clients") && <a href="#/admin/clients" onClick={close}>Add or manage clients and tenants</a>}
  </div>;
}

interface Status {account?:string; signedIn:boolean;client?:{connected:boolean;tenantId?:string;account?:string;signedIn:boolean;own:boolean;at?:string}}
/** Whether the person can sign in to Microsoft from the console (local mode with the sign-in module). */
export const canSignIn=(me:Me)=>!!me.selfApprove && me.modules.some(m=>m.id==="signin");

/** Microsoft sign-in for the console and the selected client's tenant, opened from your menu. */
export function SignInDialog({name,admin,reload,close}: Readonly<{reload:()=>void;name?:string;admin:boolean;close:()=>void}>) {
  const {data,loading,error,again}=useData<Status>("/api/signin/status");
  const [waiting,wait]=useState<Window>();
  const action=useAction();
  const c=data?.client;
  useEffect(()=>{
    if(!waiting)return;
    const refresh=()=>{again();reload();wait(undefined);action.clear();};
    const timer=setInterval(()=>{if(waiting.closed) refresh();},1500);
    const stop=setTimeout(refresh,300000);
    window.addEventListener("focus",refresh);
    return ()=>{clearInterval(timer);window.removeEventListener("focus",refresh);clearTimeout(stop);};
  },[waiting]);
  const start=(forClient:boolean)=>action.run(async()=>{
    const tab=window.open("about:blank","_blank");
    if(!tab)throw new Error("Allow pop-ups for this console and try again.");
    tab.opener=null;
    try {
      const {url}=await api<{url:string}>("/api/signin/start",{method:"POST",body:{forClient}});
      tab.location.replace(url);
      wait(tab);
    } catch(e) {tab.close();throw e;}
  },"Finish signing in with Microsoft in the new tab.");
  return <>
    <ActionDialog title="Microsoft sign-in" close={close}>
      <State loading={loading} error={error}>
        {name && <strong>{name}</strong>}
        {c?.connected && <>
          <span>Tenant {c.tenantId}</span>
          <p>{c.signedIn?"Using "+(c.account??"your Microsoft account"):"Not signed in to this tenant."}</p>
          <Button appearance="primary" disabled={action.busy} onClick={()=>start(true)}>Sign in to this tenant</Button>
        </>}
        {name && !c?.connected && <p>Set up this client’s connection to sign in to its tenant.</p>}
        {data?.account && <span>Default account · {data.account}</span>}
        <Button appearance={c?.connected?"secondary":"primary"} disabled={action.busy} onClick={()=>start(false)}>
          {data?.signedIn?"Switch Microsoft account":"Sign in with Microsoft"}</Button>
        {admin && <a href="#/admin/clients" onClick={close}>Find clients and manage connections</a>}
        {action.note}
        <Button appearance="subtle" onClick={()=>{action.clear();again();}}>Refresh sign-in status</Button>
      </State>
    </ActionDialog>
  </>;
}
