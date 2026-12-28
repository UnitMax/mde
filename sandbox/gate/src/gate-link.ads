with Interfaces;         use Interfaces;
with Gate.Core;          use Gate.Core;
with Gate.Log;           use Gate.Log;
with Gate.Messages;      use Gate.Messages;
with Gate.Net;           use Gate.Net;
with Gate.Rule_Messages; use Gate.Rule_Messages;
with Gate.Rules;         use Gate.Rules;
with Gate.State;         use Gate.State;

--  The link to MDE: rules and answers come in, the log and the questions go out. This is the only place where the
--  rules can change.
package Gate.Link with SPARK_Mode is

   Version : constant := 1;

   Out_Size : constant := 32_768;
   type Out_Buffer is record
      Count : Natural range 0 .. Out_Size := 0;
      Data  : Bytes (1 .. Out_Size) := [others => 0];
   end record;

   In_Size : constant := Max_Message + 2;

   type Question_IDs is array (Slot) of Unsigned_64;

   type Link_State is record
      Connected : Boolean := False;
      Run       : Unsigned_64 := 0;     --  tells MDE one run of the gate from another
      In_Count  : Natural range 0 .. In_Size := 0;
      In_Data   : Bytes (1 .. In_Size) := [others => 0];
      Output    : Out_Buffer;
      Next      : Sequence range 1 .. Sequence'Last := 1;        --  the next event to send
      Asked     : Question_IDs := [others => 0];   --  the question of each slot that MDE was sent, 0 for none
      Has_More  : Boolean := False;     --  not everything that is new fitted into the output yet
      Rules     : Draft;                --  the rules being received
   end record;

   --  One message from MDE. Lost: it makes no sense, so the link has to end.
   procedure Handle (L : in out Link_State; R : in out Rule_Set; S : in out Gate_State; M : Bytes; Lost : out Boolean)
   with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S)
               and then M'First = 1 and then M'Last in 1 .. Max_Message
               and then L.Output.Count <= Out_Size - 256,
     Post   => Is_Sound (R, S)
               and then L.In_Count = L'Old.In_Count
               --  Block means stop.
               and then (if M'Last = 1 and then M (1) = Block then not S.In_Force and then Is_All_Closed (S))
               --  Only the end of a set of rules changes the rules, to valid ones. If they are not valid all ends.
               and then (if M (1) /= Rules_End then R = R'Old)
               and then (if R /= R'Old then Is_Valid (R))
               and then (if M (1) not in Rules_End | Alive then S.Heard_At = S'Old.Heard_At)
               --  Only an answer that says yes gives a request a yes, and only the one it names.
               and then (for all C in Slot =>
                           (if S.Connections (C).Said_Yes and then not S'Old.Connections (C).Said_Yes then
                              M (1) = Answer and then M'Last = 10 and then M (10) = 1
                              and then S'Old.Connections (C).Phase = Asking
                              and then U64 (M, 2) = S'Old.Connections (C).ID));

   --  Takes a new link, which replaces the one there was, and starts to send it the log from its beginning.
   procedure Take_Link (L : in out Link_State) with Global => (In_Out => World);

   --  Reads what MDE sent, if Ready says there is something, and handles every message that is complete.
   procedure Hear (L : in out Link_State; R : in out Rule_Set; S : in out Gate_State; Ready : Boolean) with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S);

   --  Sends what is new in the log and the questions.
   procedure Speak (L : in out Link_State; R : Rule_Set; S : in out Gate_State) with
     Global => (In_Out => World, Proof_In => (Is_Open, Reached_For)),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S);

   --  Whether a whole message is waiting that Hear had no room to answer.
   function Has_Message (L : Link_State) return Boolean is
     (L.Connected
      and then L.In_Count >= 2
      and then L.In_Count >= U16 (L.In_Data, 1) + 2
      and then L.Output.Count <= Out_Size - 256);

end Gate.Link;
