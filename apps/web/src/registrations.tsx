import { Button, Link } from "@fluentui/react-components";
import { DataTable, Section } from "./kit.js";
import { Head, NeedClient, State, useData, type PageProps } from "./pages.js";

type Credential = {key:string;name:string;kind:string;owner:string;date:string;days:number;status:string;usedBy:string[];fix:{url:string}};
type Guest = {id:string;name?:string;login?:string;enabled?:boolean;invitation?:string;created?:string;last?:string;usage:string};

/** Read-only directory review with separate errors for applications and guests. */
export function Registrations({client,me}: Readonly<PageProps>) {
  const expiry = useData<{unavailable:string[];items:Credential[]}>(client?"/api/registrations/expiry":null);
  const guests = useData<{audit:boolean;capped:boolean;guests:Guest[]}>(client?"/api/registrations/guests":null);
  if (!client) return <NeedClient me={me}/>;
  const items = expiry.data?.items ?? [];
  return <section>
    <Head crumb="Tenant" title="App registrations and guests" lede="Review secret and certificate expiry dates and the last successful sign-in recorded for each guest."/>
    <Button onClick={()=>{expiry.again();guests.again();}}>Refresh</Button>
    <Section title="App credentials" sub="Soon means 30 days or less. Only credentials with an expiry date appear.">
      <State loading={expiry.loading} error={expiry.error}>
        {!!expiry.data?.unavailable.length && <p role="alert">Application users unavailable in {expiry.data.unavailable.join(", ")}.</p>}
        <DataTable label="App credentials" rows={items} viewOwner={me} rowKey={r=>r.key} columns={[
          {key:"owner",label:"Application",value:r=>r.owner,render:r=><Link href={r.fix.url} target="_blank" rel="noreferrer">{r.owner}</Link>},
          {key:"kind",label:"Type",value:r=>r.kind},{key:"name",label:"Name",value:r=>r.name},
          {key:"status",label:"Status",value:r=>r.status},{key:"date",label:"Expires",value:r=>r.date.slice(0,10)},
          {key:"days",label:"Days left",value:r=>r.days,numeric:true},{key:"env",label:"Application users in",value:r=>r.usedBy.join(", ")}
        ]}/>
      </State>
    </Section>
    <Section title="Guest accounts" sub="Unknown means there is no successful sign-in date available.">
      <State loading={guests.loading} error={guests.error}>
        {guests.data && !guests.data.audit && <p role="alert">Sign-in activity unavailable. Check Graph audit permissions and Entra licensing.</p>}
        {guests.data?.capped && <p>Showing up to 20,000 guest accounts.</p>}
        <DataTable label="Guest accounts" rows={guests.data?.guests ?? []} viewOwner={me} rowKey={g=>g.id} columns={[
          {key:"person",label:"Guest",value:g=>g.name},{key:"login",label:"Sign-in",value:g=>g.login},
          {key:"status",label:"Account",value:g=>{
            if (g.enabled===undefined) return "Unknown";
            if (g.enabled) return "Enabled";
            return "Disabled";
          }},
          {key:"invitation",label:"Invitation",value:g=>g.invitation},{key:"created",label:"Created",value:g=>g.created?.slice(0,10)},
          {key:"last",label:"Last successful sign-in",value:g=>g.last?.slice(0,10)},{key:"usage",label:"Activity",value:g=>g.usage}
        ]}/>
      </State>
    </Section>
  </section>;
}
