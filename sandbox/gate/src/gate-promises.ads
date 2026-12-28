with Gate.Addresses; use Gate.Addresses;
with Gate.Decisions; use Gate.Decisions;
with Gate.Rules;     use Gate.Rules;

--  The promises about the rules, each as one short statement about the code that decides. "Pre" is when a promise
--  applies and "Post" is what then always holds, for every possible rule set and request. Nothing here runs: the
--  prover checks the statements, and CI fails when one no longer holds.
--
--  Promises 4 and 7 to 11 are about connections, time, bytes and name lookups. They come with those parts.
package Gate.Promises with SPARK_Mode, Ghost, Pure is

   --  1. Nothing without permission.
   procedure Nothing_Without_Permission (R : Rule_Set; Q : Request; Said_Yes : Boolean) with
     Pre  => Decide (R, Q, Said_Yes).Verdict = Allow,
     Post => Has_Allow_Rule (R, Q)
             or else Said_Yes
             or else (Q.From = Model and then Is_Model_Endpoint (R, Q));

   --  2. Deny always wins, over an allow rule, a yes and the model helper.
   procedure Deny_Always_Wins (R : Rule_Set; Q : Request; Said_Yes : Boolean) with
     Pre  => Is_Denied (R, Q),
     Post => Decide (R, Q, Said_Yes).Verdict = Refuse;

   --  3. Local addresses stay closed, unless a matching rule says "private" or it is a model endpoint of yours.
   procedure Local_Addresses_Stay_Closed (R : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) with
     Pre  => May_Connect (R, Q, Said_Yes, To) and then Is_Local (To),
     Post => (for some I in 1 .. R.Allow.Count =>
                R.Allow.Items (I).May_Be_Local and then Matches (R.Allow.Items (I), Q))
             or else (Q.From = Model and then Is_Model_Endpoint (R, Q));

   --  5. Model hosts are reserved, whatever the allow rules and the person's answer say.
   procedure Model_Hosts_Are_Reserved (R : Rule_Set; Q : Request; Said_Yes : Boolean) with
     Pre  => Q.From = Web and then Is_Model_Host (R, Q) and then not R.Direct,
     Post => Decide (R, Q, Said_Yes).Verdict /= Allow;

   --  5. The model helper reaches the model endpoints and nothing else.
   procedure Model_Helper_Reaches_Only_Models (R : Rule_Set; Q : Request; Said_Yes : Boolean) with
     Pre  => Q.From = Model and then Decide (R, Q, Said_Yes).Verdict = Allow,
     Post => Is_Model_Endpoint (R, Q);

   --  6. New rules let a connection stay open only if they permit it too, just as widely and by the same way.
   procedure Kept_Connections_Are_Still_Permitted
     (Old_Rules, New_Rules : Rule_Set; Q : Request; Said_Yes : Boolean)
   with
     Pre  => Only_Adds (Old_Rules, New_Rules) and then Decide (Old_Rules, Q, Said_Yes).Verdict = Allow,
     Post => Decide (New_Rules, Q, Said_Yes).Verdict = Allow
             and then (if Decide (Old_Rules, Q, Said_Yes).May_Be_Local then
                         Decide (New_Rules, Q, Said_Yes).May_Be_Local)
             and then Goes_Upstream (Old_Rules, Q.Host) = Goes_Upstream (New_Rules, Q.Host);

   --  12. It is not just always "no": what an allow rule names is allowed, unless one of the promises above forbids
   --  it. That the decision is "yes" exactly when Is_Permitted says so is the contract of Decide itself.
   procedure Allowed_Hosts_Are_Allowed (R : Rule_Set; Q : Request) with
     Pre  => Q.From = Web and then Has_Allow_Rule (R, Q) and then not Is_Denied (R, Q)
             and then not Is_Model_Host (R, Q),
     Post => Decide (R, Q, Said_Yes => False).Verdict = Allow;

end Gate.Promises;
