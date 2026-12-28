with Interfaces;     use Interfaces;
with Gate.Decisions; use Gate.Decisions;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Rules;     use Gate.Rules;

--  The network log. MDE is sent every event; the gate keeps the newest, so that a new link can be sent them again.
package Gate.Log with SPARK_Mode, Pure is

   --  Milliseconds of a clock that never runs backwards.
   type Time is range 0 .. 2 ** 62;

   type Event_Kind is (No_Event, Allow_Event, Block_Event, Ask_Event, End_Event, Limit_Event);

   --  How a connection was asked for.
   type Route is (By_Connect, By_HTTP, By_Model_Helper, By_Reviewer);

   type Short_Text is record
      Length : Natural range 0 .. 255 := 0;
      Text   : String (1 .. 255) := [others => ' '];
   end record;

   --  What a question shows about a model helper's request. It is the helper's word and decides nothing.
   type Details is record
      Via      : Route := By_Connect;
      Provider : Short_Text;
      Method   : Short_Text;
      Path     : Short_Text;
   end record;

   type Event is record
      Kind         : Event_Kind := No_Event;
      At_Time      : Time := 0;
      ID           : Unsigned_64 := 0;   --  of the request; its question, start and end carry the same one
      Host         : Hostname;
      Port         : Port_Number := 0;
      Shown        : Details;
      Direct_Model : Boolean := False;
      Why          : Reason := None;
      Detail       : Natural range 0 .. 999 := 0;   --  what an upstream proxy answered that did not open a tunnel
      Sent         : Unsigned_64 := 0;
      Received     : Unsigned_64 := 0;
   end record;

   Capacity : constant := 2_048;
   type Sequence is range 0 .. 2 ** 62;   --  the first event has 1
   type Event_Array is array (Sequence range 0 .. Capacity - 1) of Event;

   type Event_Log is record
      Last  : Sequence := 0;   --  the newest event
      Read  : Sequence := 0;   --  the newest one that MDE was sent
      Items : Event_Array;     --  event N is at N mod Capacity
   end record;

   function Is_Sound (L : Event_Log) return Boolean is (L.Read <= L.Last and then L.Last - L.Read <= Capacity);

   function Unread (L : Event_Log) return Sequence is (L.Last - L.Read) with Pre => Is_Sound (L);

   --  Whether one more event fits without losing one that MDE was not sent.
   function Has_Room (L : Event_Log; Count : Sequence := 1) return Boolean is
     (Unread (L) <= Capacity - Count and then L.Last <= Sequence'Last - Count)
   with Pre => Is_Sound (L) and then Count in 1 .. 2;

   --  Refusals stop filling the log at half of it and nothing new is opened then, so that connections that are open
   --  find room for their end.
   function Is_Half_Full (L : Event_Log) return Boolean is
     (Unread (L) >= Capacity / 2 or else L.Last >= Sequence'Last - 2)
   with Pre => Is_Sound (L);

   procedure Append (L : in out Event_Log; E : Event) with
     Pre  => Is_Sound (L) and then Has_Room (L),
     Post => Is_Sound (L)
             and then L.Last = L'Old.Last + 1
             and then L.Read = L'Old.Read
             and then L.Items (L.Last mod Capacity) = E
             --  Nothing that MDE was not sent is lost.
             and then (for all N in L'Old.Read + 1 .. L'Old.Last =>
                         L.Items (N mod Capacity) = L'Old.Items (N mod Capacity));

end Gate.Log;
