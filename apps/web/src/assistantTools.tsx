import { Choice } from "./choice.js";
import { Button, Input } from "@fluentui/react-components";
import { useState } from "react";
import { api } from "./api.js";
import { Section } from "./kit.js";
import { State, useAction, useData } from "./pages.js";

interface Field { type:string; enum?:string[]; description:string; items?:{enum:string[]} }
interface Tool { name:string; title:string; description:string; inputSchema:{properties:Record<string,Field>; required?:string[]} }

export function AssistantTools() {
  const {data,loading,error}=useData<Tool[]>("/api/assistant/tools");
  const [name,pick]=useState("");
  const selected=data?.find(t=>t.name===name) ?? data?.[0];
  return <Section title="Read client data">
    <State loading={loading} error={error}>
      {selected && <>
        <Choice list label="Tool" value={selected.name} onChange={pick}
          options={(data??[]).map(t=>({value:t.name,label:t.title}))}/>
        <Query key={selected.name} tool={selected}/>
      </>}
    </State>
  </Section>;
}

function Query({tool}: Readonly<{tool:Tool}>) {
  const [answer,show]=useState("");
  const [values,set]=useState<Record<string,string>>({});
  const action=useAction();
  const fields=Object.entries(tool.inputSchema.properties);
  return <form onSubmit={event=>{
    event.preventDefault();
    show("");
    const form=new FormData(event.currentTarget);
    const args:Record<string,unknown>={};
    for (const [key,f] of fields) {
      const v=String(values[key]??form.get(key)??"").trim();
      if (v) if (f.type==="number") args[key] = Number(v);
      else if (f.type==="boolean") args[key] = v==="true";
      else if (f.type==="array") args[key] = v.split(",").map(s=>s.trim());
      else args[key] = v;
    }
    void action.run(async()=>show((await api<{text:string}>("/api/assistant/query",{method:"POST",body:{name:tool.name,arguments:args}})).text));
  }}>
    <p>{tool.description}</p>
    {fields.map(([key,f])=>{
      const required=tool.inputSchema.required?.includes(key);
      const options=f.type==="boolean"?["true","false"]:f.enum;
      return <div key={key}>{f.description}{required?" *":""}<br/>
        {options?<Choice list label={f.description} value={values[key]??""} onChange={v=>set({...values,[key]:v})}
          options={["",...options].map(value=>({value,label:value||"Default"}))}/>:
          <Input aria-label={f.description} name={key} required={required} type={f.type==="number"?"number":"text"}/>}
      {f.items && <small> Separate with commas. {f.items.enum.join(", ")}</small>}</div>;
    })}
    <Button appearance="primary" type="submit" disabled={action.busy}>{tool.name==="compare_environments"?"Compare live":"Read saved data"}</Button>
    {action.note}
    {answer && <pre aria-live="polite" style={{whiteSpace:"pre-wrap",overflowWrap:"anywhere"}}>{answer}</pre>}
  </form>;
}
