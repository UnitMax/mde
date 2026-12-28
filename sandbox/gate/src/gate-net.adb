with Ada.Command_Line;
with Interfaces.C; use Interfaces.C;
with System;

--  Not proved: this is the trusted edge. It keeps the descriptor of every slot and passes each call on to one small
--  function in gate_net.c.
package body Gate.Net with SPARK_Mode => Off is

   No_File : constant int := -1;
   type Files is array (Slot) of int;
   Remotes : Files := [others => No_File];
   Helpers : Files := [others => No_File];
   Lookups : Files := [others => No_File];
   MDE     : int := No_File;

   Web_Listener, Model_Listener, Control_Listener : int := No_File;

   function C_Start return Unsigned_64 with Import, Convention => C, External_Name => "gate_start";
   function C_Listen (Root, Name : char_array) return int with
     Import, Convention => C, External_Name => "gate_listen";
   function C_Accept (Listener : int) return int with Import, Convention => C, External_Name => "gate_accept";
   function C_Connect (To : System.Address; Port : Unsigned_16) return int with
     Import, Convention => C, External_Name => "gate_connect";
   function C_Connected (File : int) return int with Import, Convention => C, External_Name => "gate_connected";
   function C_Receive (File : int; Data : System.Address; Size : int) return int with
     Import, Convention => C, External_Name => "gate_receive";
   function C_Send (File : int; Data : System.Address; Size : int) return int with
     Import, Convention => C, External_Name => "gate_send";
   procedure C_Close (File, Abort_It : int) with Import, Convention => C, External_Name => "gate_close";
   function C_Clock return Integer_64 with Import, Convention => C, External_Name => "gate_clock";
   function C_Random return Unsigned_16 with Import, Convention => C, External_Name => "gate_random";
   procedure C_Find_DNS (File : char_array; Port : int) with
     Import, Convention => C, External_Name => "gate_find_dns";
   function C_Read_Hosts (File, Name : char_array; To : System.Address; Most : int) return int with
     Import, Convention => C, External_Name => "gate_read_hosts";
   function C_Open_DNS return int with Import, Convention => C, External_Name => "gate_open_dns";
   procedure C_Wait (Files, Flags : System.Address; Count, Milliseconds : int) with
     Import, Convention => C, External_Name => "gate_wait";

   --  What C returned: how many bytes, -1 for nothing now, -2 for over.
   procedure Report (Returned : int; Count : out Natural; Result : out Outcome) is
   begin
      Count := (if Returned > 0 then Natural (Returned) else 0);
      Result := (if Returned > 0 then Done elsif Returned = -1 then Nothing else Over);
   end Report;

   procedure Read (File : int; Data : in out Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Report ((if File = No_File then -2 else C_Receive (File, Data'Address, Data'Length)), Count, Result);
   end Read;

   procedure Write (File : int; Data : Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Report ((if File = No_File then -2 else C_Send (File, Data'Address, Data'Length)), Count, Result);
   end Write;

   procedure Shut (File : in out int; Abort_It : Boolean := False) is
   begin
      if File /= No_File then
         C_Close (File, Boolean'Pos (Abort_It));
         File := No_File;
      end if;
   end Shut;

   ------------------------------------------------------------------ the internet

   procedure Connect (R : Rule_Set; S : Gate_State; C : Slot; Started : out Boolean) is
      pragma Unreferenced (R);
      X : Connection renames S.Connections (C);
   begin
      Shut (Remotes (C), Abort_It => True);
      Remotes (C) := int'Max (No_File, C_Connect (X.To'Address, Unsigned_16 (X.To_Port)));
      Started := Remotes (C) /= No_File;
   end Connect;

   procedure Finish_Connect (S : Gate_State; C : Slot; Connected : out Boolean) is
      pragma Unreferenced (S);
   begin
      Connected := Remotes (C) /= No_File and then C_Connected (Remotes (C)) /= 0;
   end Finish_Connect;

   procedure Send
     (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes; Count : out Natural; Result : out Outcome)
   is
      pragma Unreferenced (R, S);
   begin
      Write (Remotes (C), Data, Count, Result);
   end Send;

   procedure Receive (C : Slot; Data : in out Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Read (Remotes (C), Data, Count, Result);
   end Receive;

   procedure Close (C : Slot; Abort_It : Boolean) is
   begin
      Shut (Remotes (C), Abort_It);
   end Close;

   ------------------------------------------------------------------ the DNS server

   procedure Ask_DNS (R : Rule_Set; S : Gate_State; C : Slot; Wanted : Address_Kind; Q : DNS_Question) is
      pragma Unreferenced (R, S, Wanted);
      Unused : int;   --  a question that got lost is asked again
   begin
      if Lookups (C) = No_File then
         Lookups (C) := int'Max (No_File, C_Open_DNS);
      end if;
      if Lookups (C) /= No_File then
         Unused := C_Send (Lookups (C), Q.Data'Address, int (Q.Length));
      end if;
   end Ask_DNS;

   procedure Receive_DNS (C : Slot; Data : in out Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Read (Lookups (C), Data, Count, Result);
   end Receive_DNS;

   procedure Close_DNS (C : Slot) is
   begin
      Shut (Lookups (C));
   end Close_DNS;

   procedure Get_Random (Value : out Unsigned_16) is
   begin
      Value := C_Random;
   end Get_Random;

   ------------------------------------------------------------------ the clock

   procedure Read_Clock (Now : in out Time) is
   begin
      Now := Time'Max (Now, Time (C_Clock));
   end Read_Clock;

   ------------------------------------------------------------------ the helpers

   procedure Accept_Helper (From : Helper; C : Slot; Taken : out Boolean) is
      File : constant int := C_Accept ((case From is when Web => Web_Listener, when Model => Model_Listener));
   begin
      Taken := File >= 0;
      if Taken then
         Shut (Helpers (C));
         Helpers (C) := File;
      end if;
   end Accept_Helper;

   procedure Receive_From_Helper (C : Slot; Data : in out Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Read (Helpers (C), Data, Count, Result);
   end Receive_From_Helper;

   procedure Send_To_Helper (C : Slot; Data : Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Write (Helpers (C), Data, Count, Result);
   end Send_To_Helper;

   procedure Close_Helper (C : Slot) is
   begin
      Shut (Helpers (C));
   end Close_Helper;

   ------------------------------------------------------------------ the link to MDE

   procedure Accept_Link (Taken : out Boolean) is
      File : constant int := C_Accept (Control_Listener);
   begin
      Taken := File >= 0;
      if Taken then
         Shut (MDE);
         MDE := File;
      end if;
   end Accept_Link;

   procedure Receive_From_MDE (Data : in out Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Read (MDE, Data, Count, Result);
   end Receive_From_MDE;

   procedure Send_To_MDE (Data : Bytes; Count : out Natural; Result : out Outcome) is
   begin
      Write (MDE, Data, Count, Result);
   end Send_To_MDE;

   procedure Close_Link is
   begin
      Shut (MDE);
   end Close_Link;

   ------------------------------------------------------------------ starting and waiting

   --  Tests give other places: the folder of the socket files, a file like /etc/resolv.conf, the DNS server's port and
   --  a hosts file.
   function Argument (Number : Positive; Otherwise : String) return String is
     (if Ada.Command_Line.Argument_Count >= Number then Ada.Command_Line.Argument (Number) else Otherwise);

   procedure Start (Run : out Unsigned_64; Computer : out Address_List) is
      Root  : constant char_array := To_C (Argument (1, "/run/mde"));
      Found : Address_Array := [others => [others => 0]];
      Count : int;
   begin
      Run := C_Start;
      C_Find_DNS (To_C (Argument (2, "/etc/resolv.conf")), int'Value (Argument (3, "53")));
      Computer := (others => <>);
      Count := C_Read_Hosts
        (To_C (Argument (4, "/etc/hosts")), To_C ("host.docker.internal"), Found'Address, Max_Addresses);
      for I in 1 .. Natural (Count) loop
         Add (Computer, Found (I));
      end loop;
      Control_Listener := C_Listen (Root, To_C ("control"));
      Web_Listener := C_Listen (Root, To_C ("web"));
      Model_Listener := C_Listen (Root, To_C ("model"));
   end Start;

   procedure Wait (Wanted : Readiness; At_Most : Time; Ready : out Readiness) is
      type File_List is array (int range <>) of int with Convention => C;
      Most  : constant int := 4 + 3 * int (Slot'Last);
      Files : File_List (1 .. Most);
      Flags : File_List (1 .. Most);
      Count : int := 0;

      procedure Add (File : int; To_Read, To_Write : Boolean) is
      begin
         if File /= No_File and then (To_Read or else To_Write) then
            Count := Count + 1;
            Files (Count) := File;
            Flags (Count) := Boolean'Pos (To_Read) + 2 * Boolean'Pos (To_Write);
         end if;
      end Add;

      --  Goes through the same descriptors in the same order as Add did.
      Next : int := 0;
      procedure Take (File : int; Wanted_Read, Wanted_Write : Boolean; To_Read, To_Write : out Boolean) is
      begin
         To_Read := False;
         To_Write := False;
         if File /= No_File and then (Wanted_Read or else Wanted_Write) then
            Next := Next + 1;
            To_Read := Flags (Next) mod 2 = 1;
            To_Write := Flags (Next) >= 2;
         end if;
      end Take;

      Unused : Boolean;
   begin
      Add (Control_Listener, Wanted.New_Link, False);
      Add (Web_Listener, Wanted.New_Web, False);
      Add (Model_Listener, Wanted.New_Model, False);
      Add (MDE, Wanted.Link_Read, Wanted.Link_Write);
      for C in Slot loop
         Add (Helpers (C), Wanted.Helper_Read (C), Wanted.Helper_Write (C));
         Add (Remotes (C), Wanted.Remote_Read (C), Wanted.Remote_Write (C));
         Add (Lookups (C), Wanted.DNS_Read (C), False);
      end loop;

      C_Wait (Files'Address, Flags'Address, Count, int (Time'Min (At_Most, 60_000)));

      Take (Control_Listener, Wanted.New_Link, False, Ready.New_Link, Unused);
      Take (Web_Listener, Wanted.New_Web, False, Ready.New_Web, Unused);
      Take (Model_Listener, Wanted.New_Model, False, Ready.New_Model, Unused);
      Take (MDE, Wanted.Link_Read, Wanted.Link_Write, Ready.Link_Read, Ready.Link_Write);
      for C in Slot loop
         Take (Helpers (C), Wanted.Helper_Read (C), Wanted.Helper_Write (C),
               Ready.Helper_Read (C), Ready.Helper_Write (C));
         Take (Remotes (C), Wanted.Remote_Read (C), Wanted.Remote_Write (C),
               Ready.Remote_Read (C), Ready.Remote_Write (C));
         Take (Lookups (C), Wanted.DNS_Read (C), False, Ready.DNS_Read (C), Unused);
      end loop;
   end Wait;

end Gate.Net;
