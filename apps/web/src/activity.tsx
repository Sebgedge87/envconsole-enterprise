import { useState } from "react";
import { api } from "./api.js";
import { useReview } from "./dialog.js";

/** Review one operation and report pending approval separately from an executed change. */
export function useActivity(refresh:()=>void) {
  const review = useReview();
  const [message,set] = useState("");
  function ask(title:string,detail:string,path:string,body:Record<string,string>,approval:boolean) {
    review.open({title,detail,field:"Reason",required:true,action:approval?"Ask for approval":"Submit change",
      submit:async reason=>{
        const result = await api<{status:string;results?:{ok:boolean;error?:string}[]}>(path,{method:"POST",body:{...body,reason}});
        if (result.status==="approval-needed") set(title+" · Waiting for approval.");
        else {
          const item = result.results?.[0];
          if (!item?.ok) throw new Error(item?.error || "The change failed.");
          set(title+" · Applied.");
          refresh();
        }
      }});
  }
  return {ask,feedback:<>{review.dialog}{message && <p role="status">{message}</p>}</>};
}
