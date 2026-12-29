--  Lets tests ask the gate's rules questions over standard input and output, framed like the gate's messages.
--  sandbox/proxy/gate_rules_test.go is the other end. It is not part of the gate.
with Ada.Streams;               use Ada.Streams;
with Ada.Streams.Stream_IO;     use Ada.Streams.Stream_IO;
with Interfaces;                use Interfaces;
with Gate.Addresses;            use Gate.Addresses;
with Gate.Decisions;            use Gate.Decisions;
with Gate.Hosts;                use Gate.Hosts;
with Gate.Messages;             use Gate.Messages;
with Gate.Rule_Messages;        use Gate.Rule_Messages;
with Gate.Rules;                use Gate.Rules;

procedure Gate_Check is
   type Draft_Access is access Draft;
   Current  : constant Draft_Access := new Draft;
   In_Force : constant array (0 .. 1) of Draft_Access := [new Draft, new Draft];   --  the older and the newer rules
   Input, Output : File_Type;

   procedure Reply (Values : Stream_Element_Array) is
   begin
      Write (Output, Stream_Element_Array'[Stream_Element (Values'Length)] & Values);
   end Reply;

   function Bit (Set : Boolean; Value : Stream_Element) return Stream_Element is (if Set then Value else 0);

   function Read_Exactly (Count : Natural; Into : out Stream_Element_Array) return Boolean is
      Last : Stream_Element_Offset := Into'First - 1;
      Goal : constant Stream_Element_Offset := Into'First - 1 + Stream_Element_Offset (Count);
      From : Stream_Element_Offset;
   begin
      while Last < Goal loop
         From := Last + 1;
         Read (Input, Into (From .. Goal), Last);
         if Last < From then
            return False;
         end if;
      end loop;
      return True;
   end Read_Exactly;

   function Host_From (M : Bytes; First : Positive) return Hostname is
      Result : Hostname;
   begin
      Result.Length := M'Last - First + 1;
      for I in 1 .. Result.Length loop
         Result.Text (I) := Character'Val (M (First + I - 1));
      end loop;
      return Result;
   end Host_From;

   procedure Handle (M : Bytes) is
      Outcome : Progress;
   begin
      case M (1) is
         --  A request: helper, flags (1 must ask, 2 said yes), port, host.
         when 16#F0# =>
            declare
               Q : constant Request :=
                 (From => (if M (2) = 0 then Web else Model), Must_Ask => (M (3) and 1) = 1,
                  Port => Port_Number (U16 (M, 4)), Host => Host_From (M, 6));
               D : constant Decision := Decide (In_Force (1).Rules, Q, Said_Yes => (M (3) and 2) = 2);
            begin
               Reply
                 ([Verdict'Pos (D.Verdict), Reason'Pos (D.Why),
                   Bit (D.May_Be_Local, 1) or Bit (D.Direct_Model, 2)
                   or Bit (Goes_Upstream (In_Force (1).Rules, Q.Host), 4) or Bit (Is_Valid (Q), 8)]);
            end;
         --  An address: is it local, and how is it written?
         when 16#F1# =>
            declare
               A       : Address;
               Written : Hostname;
               Answer  : Stream_Element_Array (1 .. 40) := [others => 32];
            begin
               for I in A'Range loop
                  A (I) := M (2 + I);
               end loop;
               Written := Image (A);
               Answer (1) := Bit (Is_Local (A), 1);
               for I in 1 .. Written.Length loop
                  Answer (Stream_Element_Offset (I + 1)) := Character'Pos (Written.Text (I));
               end loop;
               Reply (Answer (1 .. Stream_Element_Offset (Written.Length + 1)));
            end;
         --  A text: is it a host, and is it an address?
         when 16#F2# =>
            declare
               Host   : constant Hostname := Host_From (M, 2);
               Found  : constant Parsed := Address_In (Host);
               Answer : Stream_Element_Array (1 .. 17);
            begin
               Answer (1) := Bit (Is_Host (Host), 1) or Bit (Found.Found, 2);
               for I in Found.Value'Range loop
                  Answer (Stream_Element_Offset (I + 2)) := Stream_Element (Found.Value (I));
               end loop;
               Reply (Answer);
            end;
         --  May connections stay open when the older rules are replaced by the newer ones?
         when 16#F3# =>
            Reply ([Bit (Only_Adds (In_Force (0).Rules, In_Force (1).Rules), 1)]);
         when others =>
            Take (M, Current.all, Outcome);
            if Outcome = Complete then
               In_Force (0).all := In_Force (1).all;
               In_Force (1).all := Current.all;
            end if;
            Reply ([Progress'Pos (Outcome)]);
      end case;
   end Handle;

   Size : Stream_Element_Array (1 .. 2);
   Raw  : Stream_Element_Array (1 .. Max_Message);
begin
   Ada.Streams.Stream_IO.Open (Input, In_File, "/dev/stdin");
   Ada.Streams.Stream_IO.Open (Output, Out_File, "/dev/stdout");
   while Read_Exactly (2, Size) loop
      declare
         Length : constant Natural := Natural (Size (1)) * 256 + Natural (Size (2));
         M      : Bytes (1 .. Length);
      begin
         exit when Length = 0 or else not Read_Exactly (Length, Raw);
         for I in M'Range loop
            M (I) := Unsigned_8 (Raw (Stream_Element_Offset (I)));
         end loop;
         Handle (M);
         Flush (Output);
      end;
   end loop;
end Gate_Check;
