import { Button, Dialog, DialogActions, DialogBody, DialogContent, DialogSurface, DialogTitle, ProgressBar } from "@fluentui/react-components";
import { useEffect, useState, useSyncExternalStore } from "react";

type Task = {title:string; started:number};
let pending: Task[]=[];
const listeners=new Set<()=>void>();
const subscribe=(notify:()=>void)=>{listeners.add(notify);return ()=>{listeners.delete(notify);};};
function update(tasks:Task[]){
  pending=tasks;
  for(const notify of listeners)notify();
}

/** Delay short reads and actions. Each effect removes only its own task. */
export function useProgress(active:boolean,title:string){
  useEffect(()=>{
    if(!active||!title)return;
    const task={title,started:Date.now()};
    const timer=setTimeout(()=>update([...pending,task]),1200);
    return ()=>{
      clearTimeout(timer);
      if(pending.includes(task))update(pending.filter(t=>t!==task));
    };
  },[active,title]);
}

export function ProgressDialog({title,detail,started,done,total,hide}:{
  title:string;detail:string;started:number;done?:number;total?:number;hide:()=>void;
}){
  const [now,tick]=useState(Date.now);
  useEffect(()=>{
    const timer=setInterval(()=>tick(Date.now()),1000);
    return ()=>clearInterval(timer);
  },[]);
  const seconds=Math.max(0,Math.floor((now-started)/1000));
  return <Dialog open onOpenChange={(_,d)=>{if(!d.open)hide();}}>
    <DialogSurface className="action-dialog"><DialogBody>
      <DialogTitle>{title}</DialogTitle>
      <DialogContent>
        <p role="status">{detail}</p>
        <ProgressBar aria-label={title} value={total && done!=null?Math.min(1,done/total):undefined}/>
        <p className="muted">Elapsed {Math.floor(seconds/60)}m {seconds%60}s · Hiding this dialog keeps the task running.</p>
      </DialogContent>
      <DialogActions><Button onClick={hide}>Hide progress</Button></DialogActions>
    </DialogBody></DialogSurface>
  </Dialog>;
}

export function PendingWork(){
  const tasks=useSyncExternalStore(subscribe,()=>pending);
  const first=tasks[0];
  if(!first)return null;
  return <ProgressDialog title="Work in progress" started={first.started}
    detail={tasks.map(t=>t.title).join(" · ")} hide={()=>update([])}/>;
}
