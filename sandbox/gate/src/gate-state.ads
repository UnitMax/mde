with Interfaces;     use Interfaces;
with Gate.Addresses; use Gate.Addresses;
with Gate.Decisions; use Gate.Decisions;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Log;       use Gate.Log;
with Gate.Rules;     use Gate.Rules;

--  Everything the gate knows besides the rules, and when it may use the network. The rules are always passed on their
--  own, as a value that cannot be changed: only Gate.Core.Apply_Rules, which acts on MDE's word, can change them.
-- The trusted functions in Gate.Net can only be called
--  while May_Open or May_Send is true, so together with Gate.Rules this is the file to read with care.
package Gate.State with SPARK_Mode, Pure is

   Lease : constant Time := 30_000;   --  how long rules hold without a sign of life from MDE

   --  Requests beyond Max_Active are told that the gate is busy; the rest of the slots are there to do that.
   Max_Active : constant := 256;
   type Slot is range 1 .. 272;

   type Connection_Phase is
     (Free,
      Reading,      --  a helper connected and has not said yet what it wants
      Asking,       --  the person is asked
      Ready,        --  permitted and in the log
      Connecting,   --  the network is used from here
      Relaying,     --  bytes go both ways
      Closed,       --  the network is no longer used
      Ending);      --  only the end is still missing in the log

   type Connection is record
      Phase          : Connection_Phase := Free;
      ID             : Unsigned_64 := 0;
      Request        : Rules.Request;
      Shown          : Details;
      Direct_Model   : Boolean := False;
      Said_Yes       : Boolean := False;      --  the person said yes to this very request
      To             : Address := [others => 0];
      Deadline       : Time := 0;             --  of Reading, Asking and Connecting
      Sent           : Unsigned_64 := 0;
      Received       : Unsigned_64 := 0;
      Why            : Reason := None;        --  it ended
   end record;

   type Connection_Array is array (Slot) of Connection;

   type Gate_State is record
      In_Force      : Boolean := False;       --  there are rules
      Heard_At      : Time := 0;              --  MDE's last sign of life
      Now           : Time := 0;              --  the clock when it was last read
      Uploaded      : Unsigned_64 := 0;       --  every byte sent since the gate started
      Limit_Noted   : Boolean := False;       --  the log says that the upload limit is reached
      Last_ID       : Unsigned_64 := 0;
      Connections   : Connection_Array;
      Log           : Event_Log;
   end record;

   function Uses_Network (P : Connection_Phase) return Boolean is (P in Connecting | Relaying);

   --  There are rules, and MDE was heard from in the last 30 seconds.
   function Is_In_Force (S : Gate_State) return Boolean is
     (S.In_Force and then S.Now >= S.Heard_At and then S.Now - S.Heard_At < Lease);

   function Upload_Left (R : Rule_Set; S : Gate_State) return Unsigned_64 is
     (if R.Upload_Limit = 0 then Unsigned_64'Last
      elsif S.Uploaded >= R.Upload_Limit then 0
      else R.Upload_Limit - S.Uploaded);

   --  The rules permit this request to this address, with the person's yes if there was one.
   function Allows (R : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) return Boolean is
     (May_Connect (R, Q, Said_Yes, To)
      and then not Goes_Upstream (R, Q.Host)
      --  An address goes to that address and nowhere else.
      and then (if Address_In (Q.Host).Found then To = Address_In (Q.Host).Value));
   --  The prover looks inside only where it is told to, which is a matter of speed.
   pragma Annotate (GNATprove, Hide_Info, "Expression_Function_Body", Allows);

   function Is_Allowed (R : Rule_Set; C : Connection) return Boolean is
     (Allows (R, C.Request, C.Said_Yes, C.To));

   --  The log says that this request was opened.
   function Is_Logged (L : Event_Log; C : Connection) return Boolean is
     (for some E of L.Items =>
        E.Kind = Allow_Event and then E.ID = C.ID and then E.Port = C.Request.Port
        and then E.Host = C.Request.Host);

   ------------------------------------------------------------------ when the network may be used

   function May_Open (R : Rule_Set; S : Gate_State; C : Slot) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Ready
      and then Is_Allowed (R, S.Connections (C))
      and then Is_Logged (S.Log, S.Connections (C)));

   function May_Send (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Relaying
      and then Is_Allowed (R, S.Connections (C))
      and then Count <= Upload_Left (R, S));

   ------------------------------------------------------------------ who may change what

   --  What can happen without MDE: time passes, bytes flow, requests come and go. Permission is never renewed, and no
   --  request gains a yes.
   function Only_MDE_Could_Do_More (Before, After : Gate_State) return Boolean is
     (After.Heard_At = Before.Heard_At
      and then (if After.In_Force then Before.In_Force)
      and then After.Now >= Before.Now
      and then After.Uploaded >= Before.Uploaded
      and then After.Last_ID >= Before.Last_ID
      and then (for all C in Slot =>
                  (if After.Connections (C).Said_Yes then
                     Before.Connections (C).Said_Yes
                     and then After.Connections (C).ID = Before.Connections (C).ID
                     and then After.Connections (C).Request = Before.Connections (C).Request)))
   with Ghost;

end Gate.State;
