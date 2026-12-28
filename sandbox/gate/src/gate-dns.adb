package body Gate.DNS with SPARK_Mode is

   procedure Add (L : in out Address_List; A : Address) is
   begin
      L.Some_Local := L.Some_Local or else Is_Local (A);
      if L.Count < Max_Addresses then
         L.Count := L.Count + 1;
         L.Items (L.Count) := A;
      end if;
   end Add;

   function IPv4_First (L : Address_List) return Address_List is
      Result : Address_List := (Some_Local => L.Some_Local, others => <>);
   begin
      for Kind in Address_Kind loop
         for I in 1 .. L.Count loop
            if Is_IPv4 (L.Items (I)) = (Kind = IPv4) then
               Add (Result, L.Items (I));
            end if;
            pragma Loop_Invariant (if L.Some_Local then Result.Some_Local);
         end loop;
         pragma Loop_Invariant (if L.Some_Local then Result.Some_Local);
      end loop;
      return Result;
   end IPv4_First;

   function Question_For (Name : Hostname; Wanted : Address_Kind; ID : Unsigned_16) return DNS_Question is
      Q     : DNS_Question;
      Label : Unsigned_8 := 0;   --  characters of the label so far, from its end
      Tail  : constant Positive := Header + Name.Length + 2;   --  the zero that ends the name
   begin
      Q.Data (1) := Unsigned_8 (Shift_Right (ID, 8));
      Q.Data (2) := Unsigned_8 (ID and 16#FF#);
      Q.Data (3) := 1;    --  look further yourself
      Q.Data (6) := 1;    --  one question
      Q.Data (12) := 1;   --  one extra record: how long an answer may be
      for I in reverse 1 .. Name.Length loop
         if Name.Text (I) = '.' then
            Q.Data (Header + 1 + I) := Label;
            Label := 0;
         else
            Q.Data (Header + 1 + I) := Character'Pos (Name.Text (I));
            Label := Label + 1;
         end if;
         pragma Loop_Invariant
           (for all J in I .. Name.Length =>
              (if Name.Text (J) /= '.' then Q.Data (Header + 1 + J) = Character'Pos (Name.Text (J))));
      end loop;
      Q.Data (Header + 1) := Label;
      Q.Data (Tail) := 0;
      Q.Data (Tail + 2) := (case Wanted is when IPv4 => 1, when IPv6 => 28);   --  type
      Q.Data (Tail + 4) := 1;                                                 --  internet
      Q.Data (Tail + 7) := 41;                                                --  the extra record
      Q.Data (Tail + 8) := 16#04#;                                            --  1232 bytes
      Q.Data (Tail + 9) := 16#D0#;
      Q.Length := Tail + 4 + 11;
      return Q;
   end Question_For;

   --  Moves At_Byte behind a name, or to 0 when the message ends before it does.
   procedure Skip_Name (M : Bytes; At_Byte : in out Natural) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Answer and then At_Byte in 1 .. M'Last + 1,
     Post => At_Byte = 0 or else At_Byte in At_Byte'Old + 1 .. M'Last + 1
   is
      Size : Natural;
   begin
      while At_Byte <= M'Last loop
         pragma Loop_Invariant (At_Byte in At_Byte'Loop_Entry .. M'Last);
         pragma Loop_Variant (Increases => At_Byte);
         Size := Natural (M (At_Byte));
         if Size = 0 then
            At_Byte := At_Byte + 1;
            return;
         elsif Size >= 16#C0# then   --  the rest is elsewhere in the message
            At_Byte := (if At_Byte < M'Last then At_Byte + 2 else 0);
            return;
         elsif Size > 63 or else Size > M'Last - At_Byte then
            At_Byte := 0;
            return;
         end if;
         At_Byte := At_Byte + 1 + Size;
      end loop;
      At_Byte := 0;
   end Skip_Name;

   function Address_At (M : Bytes; At_Byte : Positive; Kind : Address_Kind) return Address is
     (case Kind is
         when IPv4 => [10 | 11 => 16#FF#, 12 => M (At_Byte), 13 => M (At_Byte + 1), 14 => M (At_Byte + 2),
                       15 => M (At_Byte + 3), others => 0],
         when IPv6 => [for I in Address'Range => M (At_Byte + I)])
   with Pre => M'First = 1 and then M'Last in 1 .. Max_Answer
               and then At_Byte <= M'Last - (case Kind is when IPv4 => 3, when IPv6 => 15);

   procedure Read_Answer
     (M : Bytes; Q : DNS_Question; Wanted : Address_Kind; Found : in out Address_List; Is_Answer : out Boolean)
   is
      Question_End : constant Positive := Q.Length - 11;
      Size         : constant Positive := (case Wanted is when IPv4 => 4, when IPv6 => 16);
      At_Byte      : Natural;
      Records      : Natural;
      Data_Length  : Natural;
   begin
      Is_Answer := False;
      if M'Last < Question_End
        or else M (1) /= Q.Data (1)
        or else M (2) /= Q.Data (2)
        or else (M (3) and 16#F8#) /= 16#80#   --  an answer, to an ordinary question
        or else M (5) /= 0
        or else M (6) /= 1
        or else (for some I in Header + 1 .. Question_End => M (I) /= Q.Data (I))
      then
         return;
      end if;
      Is_Answer := True;
      if (M (4) and 16#0F#) /= 0 then
         return;   --  no such name, or the server cannot say
      end if;

      Records := U16 (M, 7);
      At_Byte := Question_End + 1;
      for I in 1 .. Records loop
         pragma Loop_Invariant (At_Byte in Question_End + 1 .. M'Last + 1);
         pragma Loop_Invariant (if Found'Loop_Entry.Some_Local then Found.Some_Local);
         --  Name, type (2), class (2), how long it holds (4), length of the data (2), data. Records of other types say
         --  what the name's other name is; the server has followed those.
         Skip_Name (M, At_Byte);
         exit when At_Byte = 0 or else M'Last - At_Byte + 1 < 10;
         Data_Length := U16 (M, At_Byte + 8);
         exit when Data_Length > M'Last - At_Byte + 1 - 10;
         if U16 (M, At_Byte) = (case Wanted is when IPv4 => 1, when IPv6 => 28)
           and then U16 (M, At_Byte + 2) = 1
           and then Data_Length = Size
         then
            Add (Found, Address_At (M, At_Byte + 10, Wanted));
         end if;
         At_Byte := At_Byte + 10 + Data_Length;
      end loop;
   end Read_Answer;

end Gate.DNS;
