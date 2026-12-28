with Interfaces;     use Interfaces;
with Gate.Decisions; use Gate.Decisions;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Log;       use Gate.Log;
with Gate.Messages;  use Gate.Messages;
with Gate.Net;       use Gate.Net;
with Gate.Rules;     use Gate.Rules;
with Gate.State;     use Gate.State;

--  What the gate does when something happens. The contracts here carry the promises about connections; see
--  Gate.Promises for which is where.
package Gate.Core with SPARK_Mode is

   --  Bytes on their way, one buffer for each direction. Data (First .. Last) still has to go out.
   Buffer_Size : constant := 16_384;
   type Buffer is record
      First : Positive range 1 .. Buffer_Size + 1 := 1;
      Last  : Natural range 0 .. Buffer_Size := 0;
      Data  : Bytes (1 .. Buffer_Size) := [others => 0];
   end record;
   function Is_Empty (B : Buffer) return Boolean is (B.First > B.Last);

   type Buffer_Pair is record
      Up   : Buffer;   --  from the helper to the outside; while Reading, the helper's message so far
      Down : Buffer;
   end record;
   type Buffer_Array is array (Slot) of Buffer_Pair;

   --  Always true between two events: a slot has a connection to the outside only if its phase says so, and every such
   --  connection is one the rules in force permit right now.
   function Is_Sound (R : Rule_Set; S : Gate_State) return Boolean is
     (Is_Sound (S.Log)
      and then S.Now >= S.Heard_At
      and then (for all C in Slot =>
                  Is_Open (C) = Uses_Network (S.Connections (C).Phase)
                  and then Reached_For (C) <= S.Last_ID
                  and then (if Uses_Network (S.Connections (C).Phase) then
                              S.In_Force and then Is_Allowed (R, S.Connections (C)))
                  and then (if S.Connections (C).Phase = Tunnelling then S.Connections (C).Via_Proxy)
                  and then (if S.Connections (C).Phase = Relaying and then S.Connections (C).Via_Proxy then
                              S.Connections (C).Is_Granted)
                  and then (if S.Connections (C).Phase in Asking | Looking_Up | Ready | Connecting then
                              Reached_For (C) /= S.Connections (C).ID and then S.Connections (C).ID <= S.Last_ID)))
   with Ghost, Global => (Input => (Is_Open, Reached_For));

   --  No connection to the outside, no open question, no lookup.
   function Is_All_Closed (S : Gate_State) return Boolean is
     (for all C in Slot => not Is_Open (C) and then S.Connections (C).Phase not in Asking | Looking_Up | Ready)
   with Ghost, Global => (Input => Is_Open);

   ------------------------------------------------------------------ what MDE says

   --  Every permission is taken away: Block, and also silence and new rules that take something away.
   procedure Revoke (R : Rule_Set; S : in out Gate_State) with
     Global => (In_Out => (World, Is_Open), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S)
               and then Only_MDE_Could_Do_More (S'Old, S)
               and then not S.In_Force
               and then Is_All_Closed (S)
               and then S.Now = S'Old.Now;

   procedure Apply_Rules (R : in out Rule_Set; S : in out Gate_State; New_Rules : Rule_Set) with
     Global => (In_Out => (World, Is_Open), Output => Time_Is_Fresh, Proof_In => Reached_For),
     Pre    => Is_Sound (R, S) and then Is_Valid (New_Rules),
     Post   => Is_Sound (R, S)
               and then Is_Valid (R)
               and then S.In_Force
               and then R = New_Rules
               and then S.Heard_At = S.Now
               --  Rules that take something away end everything that is open.
               and then (if not (S'Old.In_Force and then Only_Adds (R'Old, New_Rules)) then Is_All_Closed (S))
               and then (for all C in Slot => (if S.Connections (C).Said_Yes then S'Old.Connections (C).Said_Yes));

   --  A sign of life renews the rules it names, unless their time is over.
   procedure Keep_Alive (R : Rule_Set; S : in out Gate_State; Revision : Unsigned_64) with
     Global => (In_Out => World, Output => Time_Is_Fresh, Proof_In => (Is_Open, Reached_For)),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S)
               and then S.In_Force = S'Old.In_Force
               and then (for all C in Slot => Is_Unchanged (S'Old.Connections (C), S.Connections (C)))
               and then (if S.Heard_At /= S'Old.Heard_At then
                           S'Old.In_Force and then Revision = R.Revision
                           and then S.Now - S'Old.Heard_At < Lease);

   --  The person's answer to a question. Taken is False when nobody waits for it any more.
   procedure Take_Answer
     (R : Rule_Set; S : in out Gate_State; ID : Unsigned_64; Yes : Boolean; Taken : out Boolean)
   with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S)
               and then S.Heard_At = S'Old.Heard_At
               and then (if S.In_Force then S'Old.In_Force)
               --  A request gains a yes only if this is the answer to its own open question.
               and then (for all C in Slot =>
                           (if S.Connections (C).Said_Yes then
                              S.Connections (C).ID = S'Old.Connections (C).ID
                              and then S.Connections (C).Request = S'Old.Connections (C).Request
                              and then
                                (S'Old.Connections (C).Said_Yes
                                 or else (Yes
                                          and then S'Old.Connections (C).Phase = Asking
                                          and then S'Old.Connections (C).ID = ID
                                          and then S'Old.Now < S'Old.Connections (C).Deadline))));

   --  MDE wants to send Size bytes for the sandbox itself, for the tool reviewer. It may if the host is a model host,
   --  no deny rule names it and all of them fit the upload limit; then they are counted.
   procedure Take_Reviewer_Request
     (R : Rule_Set; S : in out Gate_State; Host : Hostname; Port : Port_Number; Size : Unsigned_64; Why : out Reason)
   with
     Global => (Proof_In => (Is_Open, Reached_For)),
     Pre    => Is_Sound (R, S) and then Size <= 2 ** 26,
     Post   => Is_Sound (R, S)
               and then Only_MDE_Could_Do_More (S'Old, S)
               and then S.Uploaded = S'Old.Uploaded + (if Why = None then Size else 0)
               and then (if Why = None then
                           Is_In_Force (S'Old)
                           and then Size <= Upload_Left (R, S'Old)
                           and then not Is_Denied (R, (Model, Host, Port, False))
                           and then Is_Model_Host (R, (Model, Host, Port, False)));

   ------------------------------------------------------------------ what happens without MDE

   --  Time passed: silence, questions nobody answered, lookups and connections that did not come about.
   procedure Pass_Time (R : Rule_Set; S : in out Gate_State) with
     Global => (In_Out => (World, Is_Open), Output => Time_Is_Fresh, Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S)
               and then Only_MDE_Could_Do_More (S'Old, S)
               and then (if not Is_In_Force (S) then not S.In_Force and then Is_All_Closed (S));

   --  A helper connected through the socket file of From.
   procedure Take_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; From : Helper) with
     Global => (In_Out => World, Proof_In => (Is_Open, Reached_For)),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  A slot's helper has something to read, or left.
   procedure Hear_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  The DNS server answered a slot's question.
   procedure Hear_DNS (R : Rule_Set; S : in out Gate_State; C : Slot) with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  A slot's connection can take bytes, or its start is over.
   procedure Serve_Remote (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open, Reached_For, Time_Is_Fresh)),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  A slot's connection has something to read, or ended.
   procedure Hear_Remote (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  A slot's helper can take bytes.
   procedure Serve_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

end Gate.Core;
