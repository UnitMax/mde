with Interfaces; use Interfaces;
with Gate.Hosts;
with Gate.Rules; use Gate.Rules;

--  The decisions the gate makes with its rules.
package Gate.Decisions with SPARK_Mode, Pure is

   --  Why something was refused or ended. Only its position is sent; sandbox/proxy/wire.go has the same list.
   type Reason is
     (None, Deny_Rule, Not_Allowed, Model_Host, Upload_Limit, Denied, No_Answer, Helper_Left, Local_Address, Lookup,
      Connect, Upstream, Paused, Not_Model, Not_Inference, Invalid, Busy, Rules_Changed, Log_Full);

   type Verdict is (Refuse, Allow, Ask);

   type Decision is record
      Verdict      : Decisions.Verdict := Refuse;
      Why          : Reason := None;      --  of a refusal
      May_Be_Local : Boolean := False;
      Direct_Model : Boolean := False;    --  a web request to a model host, which the question then says
   end record;

   function Decide (R : Rule_Set; Q : Request; Said_Yes : Boolean) return Decision with
     Post =>
       (Decide'Result.Verdict = Allow) = Is_Permitted (R, Q, Said_Yes)
       and then Decide'Result.May_Be_Local = (Decide'Result.Verdict = Allow and then May_Be_Local (R, Q))
       --  It asks exactly when that is wanted and a yes could still count.
       and then (Decide'Result.Verdict = Ask) =
         (R.Ask_Seconds > 0 and then not Said_Yes and then not Is_Denied (R, Q)
          and then not Is_Permitted (R, Q, Said_Yes => False)
          and then (Q.From = Web or else Is_Model_Endpoint (R, Q)))
       and then (Decide'Result.Verdict = Refuse) = (Decide'Result.Why /= None);

   ------------------------------------------------------------------ new rules while connections are open

   function Same (A, B : Pattern) return Boolean is (A.Below = B.Below and then Hosts.Same (A.Host, B.Host));
   function Same (A, B : Rule) return Boolean is
     (A.Port = B.Port and then A.May_Be_Local = B.May_Be_Local and then Same (A.Hosts, B.Hosts));
   function Same (A, B : Endpoint) return Boolean is (A.Port = B.Port and then Hosts.Same (A.Host, B.Host));
   function Same (A, B : Rule_List) return Boolean is
     (A.Count = B.Count and then (for all I in 1 .. A.Count => Same (A.Items (I), B.Items (I))));
   function Same (A, B : Endpoint_List) return Boolean is
     (A.Count = B.Count and then (for all I in 1 .. A.Count => Same (A.Items (I), B.Items (I))));
   function Same (A, B : Pattern_List) return Boolean is
     (A.Count = B.Count and then (for all I in 1 .. A.Count => Same (A.Items (I), B.Items (I))));
   function Same (A, B : Upstream_Proxy) return Boolean is
     (A.Used = B.Used
      and then (if A.Used then
                  Same (A.Server, B.Server)
                  and then A.Credentials (1 .. A.Credentials_Length) = B.Credentials (1 .. B.Credentials_Length)));

   --  Whether New_Rules take nothing away, so that open connections may stay. It errs on the side of closing them.
   --  A new rule before one for local hosts could hide it, so those keep their place.
   function Only_Adds (Old_Rules, New_Rules : Rule_Set) return Boolean is
     ((if Old_Rules.Direct then New_Rules.Direct)
      and then Old_Rules.Ask_Seconds = New_Rules.Ask_Seconds
      and then Old_Rules.Upload_Limit = New_Rules.Upload_Limit
      and then Same (Old_Rules.Deny, New_Rules.Deny)
      and then Same (Old_Rules.Models, New_Rules.Models)
      and then Same (Old_Rules.Bypass, New_Rules.Bypass)
      and then Same (Old_Rules.Upstream, New_Rules.Upstream)
      and then (for all I in 1 .. Old_Rules.Allow.Count =>
                  (for some J in 1 .. New_Rules.Allow.Count =>
                     Same (Old_Rules.Allow.Items (I), New_Rules.Allow.Items (J)))
                  and then (if Old_Rules.Allow.Items (I).May_Be_Local then
                              I <= New_Rules.Allow.Count
                              and then (for all K in 1 .. I =>
                                          Same (Old_Rules.Allow.Items (K), New_Rules.Allow.Items (K))))));

end Gate.Decisions;
