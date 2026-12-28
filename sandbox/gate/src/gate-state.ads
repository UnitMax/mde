with Interfaces;     use Interfaces;
with Gate.Addresses; use Gate.Addresses;
with Gate.Decisions; use Gate.Decisions;
with Gate.DNS;       use Gate.DNS;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Log;       use Gate.Log;
with Gate.Messages;  use Gate.Messages;
with Gate.Rules;     use Gate.Rules;
with Gate.Tunnels;   use Gate.Tunnels;

--  Everything the gate knows besides the rules, and when it may use the network. The rules are always passed on their
--  own, as a value that cannot be changed: only Gate.Core.Apply_Rules, which acts on MDE's word, can change them.
--
--  The trusted functions in Gate.Net can only be called while May_Look_Up, May_Open, May_Send or May_Ask_Proxy is
--  true, so together with Gate.Rules this is the file to read with care.
package Gate.State with SPARK_Mode, Pure is

   Lease : constant Time := 30_000;   --  how long rules hold without a sign of life from MDE

   --  Requests beyond Max_Active are told that the gate is busy; the rest of the slots are there to do that.
   Max_Active : constant := 256;
   type Slot is range 1 .. 272;

   type Connection_Phase is
     (Free,
      Reading,      --  a helper connected and has not said yet what it wants
      Asking,       --  the person is asked
      Looking_Up,   --  permitted; the DNS server is asked for the addresses
      Ready,        --  permitted and in the log
      Connecting,   --  the network is used from here
      Tunnelling,   --  an upstream proxy is asked for a tunnel
      Relaying,     --  bytes go both ways
      Closed,       --  the network is no longer used
      Ending);      --  only the end is still missing in the log

   type Kind_Flags is array (Address_Kind) of Boolean;
   type Kind_IDs is array (Address_Kind) of Unsigned_16;

   type Connection is record
      Phase          : Connection_Phase := Free;
      ID             : Unsigned_64 := 0;
      Request        : Rules.Request;
      Shown          : Details;
      Direct_Model   : Boolean := False;
      Said_Yes       : Boolean := False;      --  the person said yes to this very request
      --  Where it goes: to the host itself, or to the upstream proxy.
      Via_Proxy      : Boolean := False;
      Found          : Address_List;          --  the addresses of the name
      Tried          : Natural range 0 .. Max_Addresses := 0;   --  how many of them were tried
      To             : Address := [others => 0];
      To_Port        : Port_Number := Any_Port;
      --  Questions to the DNS server that are not answered yet.
      Waiting        : Kind_Flags := [others => False];
      Question_ID    : Kind_IDs := [others => 0];
      Ask_Again      : Time := 0;
      --  The tunnel through an upstream proxy.
      Request_Sent   : Natural range 0 .. Max_Text := 0;
      Is_Asked       : Boolean := False;      --  the whole request is sent
      Is_Granted     : Boolean := False;      --  the proxy said yes
      Detail         : Natural range 0 .. 999 := 0;   --  what it said instead
      Deadline       : Time := 0;             --  of every phase that waits for something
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
      Computer      : Address_List;           --  what "host.docker.internal" stands for
      Connections   : Connection_Array;
      Log           : Event_Log;
   end record;

   function Uses_Network (P : Connection_Phase) return Boolean is
     (P in Connecting | Tunnelling | Relaying);

   --  There are rules, and MDE was heard from in the last 30 seconds.
   function Is_In_Force (S : Gate_State) return Boolean is
     (S.In_Force and then S.Now >= S.Heard_At and then S.Now - S.Heard_At < Lease);

   function Upload_Left (R : Rule_Set; S : Gate_State) return Unsigned_64 is
     (if R.Upload_Limit = 0 then Unsigned_64'Last
      elsif S.Uploaded >= R.Upload_Limit then 0
      else R.Upload_Limit - S.Uploaded);

   --  The rules permit this request, with the person's yes if there was one, to this address and port. Some_Local: a
   --  name's addresses include a local one.
   function Allows
     (R : Rule_Set; Q : Request; Said_Yes, Via_Proxy, Some_Local : Boolean; To : Address; To_Port : Port_Number)
      return Boolean
   is
     (Is_Permitted (R, Q, Said_Yes)
      and then Via_Proxy = Goes_Upstream (R, Q.Host)
      and then
        (if Via_Proxy then
           --  The proxy is the person's own setting, so it may be local.
           To_Port = R.Upstream.Server.Port
           and then (if Address_In (R.Upstream.Server.Host).Found then
                       To = Address_In (R.Upstream.Server.Host).Value)
         else
           To_Port = Q.Port
           and then May_Connect (R, Q, Said_Yes, To)
           and then (if Some_Local then May_Be_Local (R, Q))
           --  An address goes to that address and nowhere else.
           and then (if Address_In (Q.Host).Found then To = Address_In (Q.Host).Value)));
   --  The prover looks inside only where it is told to, which is a matter of speed.
   pragma Annotate (GNATprove, Hide_Info, "Expression_Function_Body", Allows);

   function Is_Allowed (R : Rule_Set; C : Connection) return Boolean is
     (Allows (R, C.Request, C.Said_Yes, C.Via_Proxy, C.Found.Some_Local, C.To, C.To_Port));

   --  The one name the gate looks up for a request: its host, or the upstream proxy's own name.
   function Name_To_Find (R : Rule_Set; C : Connection) return Hostname is
     (if C.Via_Proxy then R.Upstream.Server.Host else C.Request.Host);

   --  The log says that this request was opened.
   function Is_Logged (L : Event_Log; C : Connection) return Boolean is
     (for some E of L.Items =>
        E.Kind = Allow_Event and then E.ID = C.ID and then E.Port = C.Request.Port
        and then E.Host = C.Request.Host);

   ------------------------------------------------------------------ when the network may be used

   function May_Look_Up (R : Rule_Set; S : Gate_State; C : Slot) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Looking_Up
      and then Is_Permitted (R, S.Connections (C).Request, S.Connections (C).Said_Yes)
      and then S.Connections (C).Via_Proxy = Goes_Upstream (R, S.Connections (C).Request.Host));

   function May_Open (R : Rule_Set; S : Gate_State; C : Slot) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Ready
      and then Is_Allowed (R, S.Connections (C))
      and then (for some I in 1 .. S.Connections (C).Found.Count =>
                  S.Connections (C).To = S.Connections (C).Found.Items (I))
      and then Is_Logged (S.Log, S.Connections (C)));

   --  The connection's own bytes. An upstream proxy gets them only once it has opened the tunnel.
   function May_Send (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Relaying
      and then Is_Allowed (R, S.Connections (C))
      and then (if S.Connections (C).Via_Proxy then S.Connections (C).Is_Granted)
      and then Count <= Upload_Left (R, S));

   --  Before that it gets the next piece of the request for a tunnel to the request's host and port, and nothing else.
   function May_Ask_Proxy (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes) return Boolean is
     (Is_In_Force (S)
      and then S.Connections (C).Phase = Tunnelling
      and then S.Connections (C).Via_Proxy
      and then Is_Allowed (R, S.Connections (C))
      and then Data'Length <= Upload_Left (R, S)
      and then Is_Part_Of
        (Data, S.Connections (C).Request_Sent,
         Tunnel_Request (R.Upstream, S.Connections (C).Request.Host, S.Connections (C).Request.Port)))
   with Pre => Data'Length > 0;

   ------------------------------------------------------------------ who may change what

   --  The same request, just as far.
   function Is_Unchanged (Before, After : Connection) return Boolean is
     (After.Phase = Before.Phase and then After.ID = Before.ID and then After.Said_Yes = Before.Said_Yes
      and then After.Request = Before.Request)
   with Ghost;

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
