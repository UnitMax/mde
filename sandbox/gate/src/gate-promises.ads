with Interfaces;     use Interfaces;
with Gate.Addresses; use Gate.Addresses;
with Gate.Decisions; use Gate.Decisions;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Log;       use Gate.Log;
with Gate.Rules;     use Gate.Rules;
with Gate.State;     use Gate.State;

--  The promises, each as one short statement. "Pre" is when a promise applies and "Post" is what then always holds,
--  for every possible rule set, request and state. Nothing here runs: the prover checks the statements, and
--  `npm run gate` fails when one no longer holds.
--
--  The first part is about Decide, the code that decides. The second is about May_Open and May_Send (Gate.State): the
--  gate has to prove one of them right before every use of the network, because Connect and Send in Gate.Net demand it.
--
--  Three promises are about what happens over time. They are the contracts of the code that acts:
--    4. One yes, one connection: Connect in Gate.Net opens nothing twice for the same request, and Take_Answer in
--       Gate.Core gives a yes only to the open question it answers.
--    6. Block means stop: Handle in Gate.Link, Revoke and Apply_Rules in Gate.Core.
--   10. Only MDE changes the rules: Handle in Gate.Link is the only place that can. Everything that happens without MDE
--       has the rules as an input it cannot change, and keeps to Only_MDE_Could_Do_More in Gate.State.
--
--  Promise 9 is about name lookups and comes with that part.
package Gate.Promises with SPARK_Mode, Ghost, Pure is

   ------------------------------------------------------------------ what is decided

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

   ------------------------------------------------------------------ when the network is used

   --  1, 2, 3. Whatever is opened or sent is permitted at that moment: by the rules in force now, not by older ones.
   procedure Every_Use_Is_Permitted (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) with
     Pre  => May_Open (R, S, C) or else May_Send (R, S, C, Count),
     Post => Is_Permitted (R, S.Connections (C).Request, S.Connections (C).Said_Yes)
             and then not Is_Denied (R, S.Connections (C).Request)
             and then (if Is_Local (S.Connections (C).To) then May_Be_Local (R, S.Connections (C).Request));

   --  7. Silence means stop: nothing is opened or sent once 30 seconds have passed without a sign of life from MDE.
   procedure Silence_Means_Stop (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) with
     Pre  => May_Open (R, S, C) or else May_Send (R, S, C, Count),
     Post => S.Now - S.Heard_At < 30_000;

   --  8. The upload limit is exact: with what is sent now, no more than the limit has been sent.
   procedure The_Upload_Limit_Is_Exact (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) with
     Pre  => May_Send (R, S, C, Count) and then Count > 0 and then R.Upload_Limit > 0,
     Post => S.Uploaded < R.Upload_Limit and then Count <= R.Upload_Limit - S.Uploaded;

   --  11. Nothing leaves unseen: a connection is in the log, with its host and port, before it is opened.
   procedure Nothing_Leaves_Unseen (R : Rule_Set; S : Gate_State; C : Slot) with
     Pre  => May_Open (R, S, C),
     Post => (for some E of S.Log.Items =>
                E.Kind = Allow_Event
                and then E.ID = S.Connections (C).ID
                and then E.Host = S.Connections (C).Request.Host
                and then E.Port = S.Connections (C).Request.Port);

end Gate.Promises;
