import { Button, Input } from "@fluentui/react-components";
import { ArrowSwap20Regular, Key20Regular, Search20Regular } from "@fluentui/react-icons";
import { useEffect, useState } from "react";
import { api, remembered, type Me } from "./api.js";
import { ActionDialog } from "./dialog.js";
import { State, useAction, useData } from "./pages.js";

interface Props {me:Me; value:string; onChange:(id:string)=>void}
export function ClientSwitcher({me,value,onChange,reload}:Props & {reload:()=>void}) {
  const [open,show]=useState(false);
  const selected=me.clients.find(c=>c.id===value);
  return <>
    <Button className="client-trigger" icon={<ArrowSwap20Regular/>} aria-haspopup="dialog"
      aria-label={"Switch client or tenant. "+(selected?.name??"All clients")} onClick={()=>show(true)}>
      <span><small>Switch client / tenant</small><strong>{selected?.name??"All clients"}</strong></span>
    </Button>
    {open && <ClientList me={me} value={value} onChange={id=>{show(false);if(id!==value) onChange(id);}} close={()=>show(false)}/>}
    {me.selfApprove && me.modules.some(m=>m.id==="signin") && <SignIn key={value} reload={reload} name={selected?.name} admin={me.menu.some(p=>p.route==="#/admin/clients")}/>}
  </>;
}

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
  return <ActionDialog title="Switch client or tenant" close={close}>
    <Input autoFocus type="search" contentBefore={<Search20Regular/>} aria-label="Search clients and tenants"
      placeholder="Client name or tenant ID" value={search} onChange={(_,d)=>set(d.value)}
      onKeyDown={e=>{if(e.key==="Enter"&&clients.length===1)onChange(clients[0]!.id);}}/>
    <Button onClick={()=>onChange("")} aria-pressed={!value}>All clients</Button>
    {!clients.length && <p>No matching client. Try a different name or tenant ID.</p>}
    {clients.map(c=><Button key={c.id} className="client-option" appearance={value===c.id?"primary":"secondary"}
      aria-pressed={value===c.id} onClick={()=>onChange(c.id)}>
      <span>{c.name}{c.isTest?" (test)":""}{value===c.id?" · Current":recent.includes(c.id)?" · Recent":""}
        <small>{c.tenantId??c.id}</small></span>
    </Button>)}
    {me.menu.some(p=>p.route==="#/admin/clients") && <a href="#/admin/clients" onClick={close}>Add or manage clients and tenants</a>}
  </ActionDialog>;
}

interface Status {account?:string; signedIn:boolean;client?:{connected:boolean;tenantId?:string;account?:string;signedIn:boolean;own:boolean;at?:string}}
function SignIn({name,admin,reload}:{reload:()=>void;name?:string;admin:boolean}) {
  const {data,loading,error,again}=useData<Status>("/api/signin/status");
  const [open,show]=useState(false);
  const [waiting,wait]=useState<Window>();
  const action=useAction();
  const c=data?.client;
  const signed=c?.connected?c.signedIn:data?.signedIn;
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
    <Button className="client-signin" icon={<Key20Regular/>} aria-haspopup="dialog" appearance={signed?"secondary":"primary"}
      onClick={()=>{again();show(true);}}>{signed?"Account":"Sign in"}</Button>
    {open && <ActionDialog title="Microsoft sign-in" close={()=>show(false)}>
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
        {admin && <a href="#/admin/clients" onClick={()=>show(false)}>Find clients and manage connections</a>}
        {action.note}
        <Button appearance="subtle" onClick={()=>{action.clear();again();}}>Refresh sign-in status</Button>
      </State>
    </ActionDialog>}
  </>;
}
