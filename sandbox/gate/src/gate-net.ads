with Interfaces;    use Interfaces;
with Gate.Log;      use Gate.Log;
with Gate.Messages; use Gate.Messages;
with Gate.Rules;    use Gate.Rules;
with Gate.State;    use Gate.State;

--  THE TRUSTED EDGE: the only code that touches the outside. Its body is not proved, so what stands here has to be
--  checked by reading gate-net.adb and gate_net.c.
--
--  "Pre" is what the rest of the gate has to prove before each call. "Post" is what we assume the call does. The rules
--  and the state are only passed so that Pre can speak about them. Nothing here waits, apart from Wait.
package Gate.Net with
  SPARK_Mode,
  Abstract_State => (World with External => (Async_Readers, Async_Writers, Effective_Reads, Effective_Writes)),
  Initializes    => (World, Is_Open, Opened_For, Time_Is_Fresh)
is
   --  What the outside looks like. These exist only for the proof.
   type Open_Flags is array (Slot) of Boolean;
   type Slot_IDs is array (Slot) of Unsigned_64;
   Is_Open       : Open_Flags := [others => False] with Ghost;   --  the slot has a connection to the outside
   Opened_For    : Slot_IDs := [others => 0] with Ghost;         --  the last request it was opened for
   Time_Is_Fresh : Boolean := False with Ghost;                  --  the clock was read after the last wait or send

   ------------------------------------------------------------------ the internet

   --  Starts to connect to the slot's address and the request's port, and nowhere else.
   procedure Connect (R : Rule_Set; S : Gate_State; C : Slot; Started : out Boolean) with
     Global => (In_Out => (World, Is_Open, Opened_For, Time_Is_Fresh)),
     Pre    => Time_Is_Fresh
               and then May_Open (R, S, C)
               and then not Is_Open (C)
               --  One permission, one connection.
               and then Opened_For (C) /= S.Connections (C).ID,
     Post   => Is_Open = (Is_Open'Old with delta C => Started)
               and then Opened_For = (Opened_For'Old with delta C => S.Connections (C).ID)
               and then not Time_Is_Fresh,
     Always_Terminates;

   --  Whether a connection that was started is there. Sends nothing.
   procedure Finish_Connect (C : Slot; Connected : out Boolean) with
     Global => (In_Out => World, Proof_In => Is_Open),
     Pre    => Is_Open (C),
     Always_Terminates;

   type Outcome is
     (Done,      --  Count bytes, at least one
      Nothing,   --  not now
      Over);     --  the other side is gone

   --  Sends the first Count bytes of Data or fewer over the slot's connection.
   procedure Send
     (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes; Count : out Natural; Result : out Outcome)
   with
     Global => (In_Out => (World, Time_Is_Fresh), Proof_In => Is_Open),
     Pre    => Time_Is_Fresh
               and then Is_Open (C)
               and then Data'Length > 0
               and then May_Send (R, S, C, Data'Length),
     Post   => Count <= Data'Length
               and then (Result = Done) = (Count > 0)
               and then not Time_Is_Fresh,
     Always_Terminates;

   procedure Receive (C : Slot; Data : in out Bytes; Count : out Natural; Result : out Outcome) with
     Global => (In_Out => World, Proof_In => Is_Open),
     Pre    => Is_Open (C) and then Data'Length > 0,
     Post   => Count <= Data'Length and then (Result = Done) = (Count > 0),
     Always_Terminates;

   --  Abort: what Linux has not sent yet is thrown away.
   procedure Close (C : Slot; Abort_It : Boolean) with
     Global => (In_Out => (World, Is_Open)),
     Post   => Is_Open = (Is_Open'Old with delta C => False),
     Always_Terminates;

   ------------------------------------------------------------------ the clock

   procedure Read_Clock (Now : in out Time) with
     Global => (In_Out => World, Output => Time_Is_Fresh),
     Post   => Now >= Now'Old and then Time_Is_Fresh,
     Always_Terminates;

   ------------------------------------------------------------------ the helpers

   --  Takes the next connection that came in through the socket file of this helper.
   procedure Accept_Helper (From : Helper; C : Slot; Taken : out Boolean) with
     Global => (In_Out => World), Always_Terminates;

   procedure Receive_From_Helper (C : Slot; Data : in out Bytes; Count : out Natural; Result : out Outcome) with
     Global => (In_Out => World),
     Pre    => Data'Length > 0,
     Post   => Count <= Data'Length and then (Result = Done) = (Count > 0),
     Always_Terminates;

   procedure Send_To_Helper (C : Slot; Data : Bytes; Count : out Natural; Result : out Outcome) with
     Global => (In_Out => World),
     Pre    => Data'Length > 0,
     Post   => Count <= Data'Length and then (Result = Done) = (Count > 0),
     Always_Terminates;

   procedure Close_Helper (C : Slot) with Global => (In_Out => World), Always_Terminates;

   ------------------------------------------------------------------ the link to MDE

   --  Takes a new link that came in through the control socket file; it replaces the one there was.
   procedure Accept_Link (Taken : out Boolean) with Global => (In_Out => World), Always_Terminates;

   procedure Receive_From_MDE (Data : in out Bytes; Count : out Natural; Result : out Outcome) with
     Global => (In_Out => World),
     Pre    => Data'Length > 0,
     Post   => Count <= Data'Length and then (Result = Done) = (Count > 0),
     Always_Terminates;

   procedure Send_To_MDE (Data : Bytes; Count : out Natural; Result : out Outcome) with
     Global => (In_Out => World),
     Pre    => Data'Length > 0,
     Post   => Count <= Data'Length and then (Result = Done) = (Count > 0),
     Always_Terminates;

   procedure Close_Link with Global => (In_Out => World), Always_Terminates;

   ------------------------------------------------------------------ starting and waiting

   --  Creates the three socket files, or ends the program. Run is a random number that tells one run of the gate from
   --  another.
   procedure Start (Run : out Unsigned_64) with Global => (In_Out => World), Always_Terminates;

   type Slot_Flags is array (Slot) of Boolean;
   type Readiness is record
      New_Link     : Boolean := False;
      New_Web      : Boolean := False;
      New_Model    : Boolean := False;
      Link_Read    : Boolean := False;
      Link_Write   : Boolean := False;
      Helper_Read  : Slot_Flags := [others => False];
      Helper_Write : Slot_Flags := [others => False];
      Remote_Read  : Slot_Flags := [others => False];
      Remote_Write : Slot_Flags := [others => False];
   end record;

   --  Waits until something wanted is ready, or the time is over. Being told wrongly does no harm.
   procedure Wait (Wanted : Readiness; At_Most : Time; Ready : out Readiness) with
     Global => (In_Out => World, Output => Time_Is_Fresh),
     Post   => not Time_Is_Fresh,
     Always_Terminates;

end Gate.Net;
