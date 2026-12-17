import { Button, Checkbox } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Choice } from "./choice.js";
import { DataTable } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

type Change={category:string;subject:string;change:string;before?:string;after?:string};
function Difference({path}: Readonly<{path:string}>){
  const {data,loading,error}=useData<{changes:Change[]}>(path);
  const [added,filter]=useState(false);
  const rows=(data?.changes??[]).map((r,index)=>({...r,index})).filter(r=>!added||r.change==="Added");
  return <State loading={loading} error={error}>
    <Checkbox label="Only additions" checked={added} onChange={(_,d)=>filter(!!d.checked)}/>
    <DataTable label="Snapshot differences" rows={rows} rowKey={r=>String(r.index)} pageSize={50} empty="No matching changes." columns={[
      {key:"change",label:"Change",value:r=>r.change},{key:"category",label:"Type",value:r=>r.category},
      {key:"subject",label:"Subject",value:r=>r.subject},{key:"before",label:"Before",value:r=>r.before??"—"},
      {key:"after",label:"After",value:r=>r.after??"—"}
    ]}/>
  </State>;
}

export function Snapshots({path}: Readonly<{path:string}>){
  const {data,loading,error,again}=useData<{list:{id:string;at:string;count:number}[];canCapture:boolean}>(path);
  const save=useAction("Reading and validating snapshot");
  const [a,setA]=useState(""),[b,setB]=useState("");
  const options=(data?.list??[]).map(r=>({value:r.id,label:new Date(r.at).toLocaleString()+" · "+r.count+" entries"}));
  const from=a||options[1]?.value,to=b||options[0]?.value;
  return <State loading={loading} error={error}>
    <p>{path.includes("sharepoint")?"Compare visible site roles, groups, item permissions and sharing links. A new grant does not establish effective access.":"Compare application and platform versions and installed extensions before and after an update."}</p>
    {data?.canCapture && <Button disabled={save.busy} onClick={()=>save.run(async()=>{
      await api(path,{method:"POST",body:{}});
      setA("");setB("");again();
    },"Snapshot saved.")}>Save snapshot</Button>}
    {save.note}
    {!from||!to?<p>Two snapshots are needed. Saved so far · {options.length}</p>:<>
      <Choice label="Before" options={options} value={from} onChange={setA}/>
      <Choice label="After" options={options} value={to} onChange={setB}/>
      {from<to?<Difference key={from+to} path={path+"&from="+from+"&to="+to}/>:<p>Choose an earlier snapshot for Before.</p>}
    </>}
  </State>;
}
