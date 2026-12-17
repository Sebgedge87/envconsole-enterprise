import { Button } from "@fluentui/react-components";
import { useState } from "react";
import { download } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable, Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

type Person = {name:string;login?:string;lastSignIn?:string;licences?:string[];months:{days:number;signIns:number}[]};
type Holder = {name:string;login:string;licences:string[];lastSignIn?:string;lastEnv?:string;avgDays:number;reason:string;verdict:string};
type Review = {warnings:string[];review?:{rows:Holder[];notes:string[];totals:Record<string,number>};
  reports:{env:string;months:string[];people:Person[];accessLogged:boolean;error?:string}[]};
const verdicts:Record<string,string> = {holders:"Holders",reclaim:"Reclaim",check:"Check",light:"Lighter licence","in-use":"In use"};

function Readings({months}: Readonly<{months:string}>) {
  const {data,error,loading,again} = useData<Review>("/api/licences/activity?months="+months);
  const file = useAction();
  const rows = data?.reports.flatMap(r=>r.people.map(p=>({...p,env:r.env,labels:r.months,logged:r.accessLogged && !r.error}))) ?? [];
  const labels = data?.reports.find(r=>r.months.length)?.months ?? [];
  const review = data?.review;
  return <>
    <div className="row-form"><Button onClick={again} disabled={loading}>Refresh</Button>
      <Button disabled={file.busy || !data} onClick={()=>file.run(()=>download("/api/licences/activity-book?months="+months,"licence-activity.xlsx"),"Downloaded.")}>Export activity to Excel</Button>{file.note}</div>
    <State loading={loading} error={error}>
      {data?.warnings.map((w,i)=><p key={i} role="alert">{w}</p>)}
      {review && <Section title="Licences to review" sub="Average active days across environments over the last three complete months.">
        <div className="tiles cards">{Object.entries(verdicts).map(([id,title])=><div className="tile" key={id}>
          <div className="tile-label">{title}</div><div className="tile-value">{review.totals[id]}</div>
        </div>)}</div>
        {review.notes.map((n,i)=><p key={i}>{n}</p>)}
        <DataTable label="Licences to review" rows={review.rows} rowKey={r=>r.login} columns={[
          {key:"verdict",label:"Suggestion",value:r=>verdicts[r.verdict]},{key:"name",label:"Holder",value:r=>r.name},
          {key:"login",label:"Sign-in",value:r=>r.login},{key:"items",label:"Licences",value:r=>r.licences.join(", ")},
          {key:"last",label:"Last sign-in",value:r=>r.lastSignIn?.slice(0,10)},{key:"env",label:"Last environment",value:r=>r.lastEnv},
          {key:"days",label:"Average days",value:r=>r.avgDays,numeric:true},{key:"reason",label:"Reason",value:r=>r.reason}
        ]}/>
      </Section>}
      <Section title="Monthly activity" sub="Days active / sign-ins. A dash means access logging is unavailable.">
        <DataTable label="Monthly activity" rows={rows} rowKey={r=>String(rows.indexOf(r))} columns={[
          {key:"env",label:"Environment",value:r=>r.env},{key:"name",label:"Person",value:r=>r.name},
          {key:"login",label:"Sign-in",value:r=>r.login},{key:"licences",label:"Licences",value:r=>r.licences?.join(", ")},
          ...labels.map((label,i)=>({key:label,label,value:(r:typeof rows[number])=>r.logged ? r.months[i]!.days+" / "+r.months[i]!.signIns : "—"}))
        ]}/>
      </Section>
    </State>
  </>;
}

/** Audit history is read on demand, separately from subscription totals. */
export function LicenceActivity() {
  const [months,set] = useState("4");
  return <>
    <Choice label="Months including this month" value={months} onChange={set}
      options={[4,6,12,24].map(n=>({value:String(n),label:n+" months"}))}/>
    <Readings key={months} months={months}/>
  </>;
}
