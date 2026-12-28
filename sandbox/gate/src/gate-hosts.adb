with Interfaces; use Interfaces;

package body Gate.Hosts with SPARK_Mode is

   subtype Group is Unsigned_16;
   type Group_List is array (0 .. 7) of Group;

   Digit : constant String (1 .. 16) := "0123456789abcdef";

   function Groups (A : Address) return Group_List is
     ([for I in 0 .. 7 => Shift_Left (Group (A (2 * I)), 8) or Group (A (2 * I + 1))]);

   procedure Append (To : in out Hostname; C : Character) with
     Pre  => To.Length < Max_Host,
     Post => To.Length = To.Length'Old + 1
   is
   begin
      To.Length := To.Length + 1;
      To.Text (To.Length) := C;
   end Append;

   procedure Append_Decimal (To : in out Hostname; Value : Unsigned_8) with
     Pre  => To.Length <= Max_Host - 3,
     Post => To.Length in To.Length'Old + 1 .. To.Length'Old + 3
   is
      V : constant Natural := Natural (Value);
   begin
      if V >= 100 then
         Append (To, Digit (V / 100 + 1));
      end if;
      if V >= 10 then
         Append (To, Digit (V / 10 mod 10 + 1));
      end if;
      Append (To, Digit (V mod 10 + 1));
   end Append_Decimal;

   procedure Append_Hex (To : in out Hostname; Value : Group) with
     Pre  => To.Length <= Max_Host - 4,
     Post => To.Length in To.Length'Old + 1 .. To.Length'Old + 4
   is
      V : constant Natural := Natural (Value);
   begin
      if V >= 16#1000# then
         Append (To, Digit (V / 16#1000# + 1));
      end if;
      if V >= 16#100# then
         Append (To, Digit (V / 16#100# mod 16 + 1));
      end if;
      if V >= 16#10# then
         Append (To, Digit (V / 16#10# mod 16 + 1));
      end if;
      Append (To, Digit (V mod 16 + 1));
   end Append_Hex;

   function Image (A : Address) return Hostname is
      Result : Hostname;
   begin
      if Is_IPv4 (A) then
         for I in 12 .. 15 loop
            if I > 12 then
               Append (Result, '.');
            end if;
            Append_Decimal (Result, A (I));
            pragma Loop_Invariant (Result.Length in 2 * (I - 12) + 1 .. 4 * (I - 12) + 3);
         end loop;
         return Result;
      end if;

      declare
         G : constant Group_List := Groups (A);
         --  The longest run of two or more zero groups, the first of equals, is written "::".
         Run_Start  : Natural range 0 .. 8 := 8;
         Run_Length : Natural range 0 .. 8 := 0;
         Length     : Natural range 0 .. 8 := 0;
         I          : Natural range 0 .. 8 := 0;
      begin
         for J in Group_List'Range loop
            Length := (if G (J) = 0 then Length + 1 else 0);
            if Length >= 2 and then Length > Run_Length then
               Run_Length := Length;
               Run_Start := J + 1 - Length;
            end if;
            pragma Loop_Invariant (Length <= J + 1);
            pragma Loop_Invariant
              (if Run_Length = 0 then Run_Start = 8 else Run_Length >= 2 and then Run_Start + Run_Length <= J + 1);
         end loop;

         while I < 8 loop
            pragma Loop_Invariant (I <= Run_Start or else I >= Run_Start + Run_Length);
            pragma Loop_Invariant (if I = 0 then Result.Length = 0 else Result.Length in 1 .. 5 * I - 1);
            pragma Loop_Invariant (if I > Run_Start then Result.Length >= 2 else Result.Length >= I);
            pragma Loop_Variant (Increases => I);
            if I = Run_Start then
               Append (Result, ':');
               Append (Result, ':');
               I := I + Run_Length;
            else
               if I > 0 and then I /= Run_Start + Run_Length then
                  Append (Result, ':');
               end if;
               Append_Hex (Result, G (I));
               I := I + 1;
            end if;
         end loop;
         return Result;
      end;
   end Image;

   function Hex_Value (C : Character) return Natural is
     (case C is
         when '0' .. '9' => Character'Pos (C) - Character'Pos ('0'),
         when 'a' .. 'f' => Character'Pos (C) - Character'Pos ('a') + 10,
         when others     => 16)
   with Post => Hex_Value'Result <= 16;

   --  Four decimal numbers with dots between them.
   function Read_IPv4 (Host : Hostname) return Parsed with
     Global => null
   is
      Result  : Parsed := (Found => False, Value => [10 | 11 => 16#FF#, others => 0]);
      Value   : Natural := 0;
      Part    : Natural range 12 .. 15 := 12;
      Started : Boolean := False;
   begin
      for I in 1 .. Host.Length loop
         pragma Loop_Invariant (Value <= 255);
         pragma Loop_Invariant (not Result.Found);
         if Host.Text (I) in '0' .. '9' then
            Value := Value * 10 + Hex_Value (Host.Text (I));
            Started := True;
            if Value > 255 then
               return Result;
            end if;
         elsif Host.Text (I) = '.' and then Started and then Part < 15 then
            Result.Value (Part) := Unsigned_8 (Value);
            Part := Part + 1;
            Value := 0;
            Started := False;
         else
            return Result;
         end if;
      end loop;
      if Part = 15 and then Started then
         Result.Value (15) := Unsigned_8 (Value);
         Result.Found := True;
      end if;
      return Result;
   end Read_IPv4;

   --  Eight hexadecimal numbers with colons between them, one run of zeros left out as "::". What is not written
   --  properly may still come out as some address here; Address_In notices.
   function Read_IPv6 (Host : Hostname) return Parsed is
      Result  : Parsed;
      G       : Group_List := [others => 0];
      Count   : Natural range 0 .. 8 := 0;   --  numbers read so far
      Gap     : Natural range 0 .. 8 := 8;   --  how many came before "::", 8 for none
      Value   : Natural := 0;
      Started : Boolean := False;

      procedure Finish_Number with
        Global => (In_Out => (G, Count, Value), Output => Started),
        Pre    => Value <= 16#FFFF# and then Count < 8,
        Post   => Value = 0 and then not Started and then Count = Count'Old + 1
      is
      begin
         G (Count) := Group (Value);
         Count := Count + 1;
         Value := 0;
         Started := False;
      end Finish_Number;

   begin
      for I in 1 .. Host.Length loop
         pragma Loop_Invariant (Value <= 16#FFFF#);
         pragma Loop_Invariant (Gap = 8 or else Gap <= Count);
         pragma Loop_Invariant (not Result.Found);
         if Hex_Value (Host.Text (I)) < 16 then
            Value := Value * 16 + Hex_Value (Host.Text (I));
            Started := True;
            if Value > 16#FFFF# or else Count = 8 then
               return Result;
            end if;
         elsif Host.Text (I) /= ':' then
            return Result;
         elsif Started then
            if Count = 8 then
               return Result;
            end if;
            Finish_Number;
         end if;
         if Host.Text (I) = ':' and then I > 1 and then Host.Text (I - 1) = ':' then
            if Gap /= 8 or else Count = 8 then
               return Result;
            end if;
            Gap := Count;
         end if;
      end loop;
      if Started then
         if Count = 8 then
            return Result;
         end if;
         G (Count) := Group (Value);
         Count := Count + 1;
      end if;
      if Gap = 8 and then Count /= 8 then
         return Result;
      end if;
      for I in 0 .. Count - 1 loop
         declare
            At_Group : constant Natural := (if I < Gap then I else 8 - Count + I);
         begin
            Result.Value (2 * At_Group) := Unsigned_8 (Shift_Right (G (I), 8));
            Result.Value (2 * At_Group + 1) := Unsigned_8 (G (I) and 16#FF#);
         end;
         pragma Loop_Invariant (not Result.Found);
      end loop;
      Result.Found := True;
      return Result;
   end Read_IPv6;

   function Address_In (Host : Hostname) return Parsed is
      Result : Parsed := Read_IPv4 (Host);
   begin
      if not Result.Found then
         Result := Read_IPv6 (Host);
      end if;
      if Result.Found and then Same (Image (Result.Value), Host) then
         return Result;
      end if;
      return (Found => False, Value => [others => 0]);
   end Address_In;

end Gate.Hosts;
