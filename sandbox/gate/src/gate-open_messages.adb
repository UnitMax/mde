with Gate.Hosts; use Gate.Hosts;

package body Gate.Open_Messages with SPARK_Mode is

   --  A text at At_Byte with its length in front. At_Byte moves behind it, or to 0 when it runs past the end.
   procedure Read_Text (M : Bytes; At_Byte : in out Natural; T : out Short_Text) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Message and then At_Byte <= M'Last + 1,
     Post => At_Byte <= M'Last + 1
             and then (if At_Byte'Old = 0 then At_Byte = 0)
   is
   begin
      T := (others => <>);
      if At_Byte = 0 or else At_Byte > M'Last or else Natural (M (At_Byte)) > M'Last - At_Byte then
         At_Byte := 0;
         return;
      end if;
      T.Length := Natural (M (At_Byte));
      for I in 1 .. T.Length loop
         T.Text (I) := Character'Val (M (At_Byte + I));
         pragma Loop_Invariant (T.Length = Natural (M (At_Byte)));
      end loop;
      At_Byte := At_Byte + 1 + T.Length;
   end Read_Text;

   procedure Read_Open (M : Bytes; From : Helper; Q : out Request; Shown : out Details; Result : out Read_Result) is
      At_Byte : Natural;
      Length  : Natural;
      Route_OK : Boolean;
   begin
      Q := (From => From, others => <>);
      Shown := (others => <>);
      Result := Malformed;
      if M'Last < 7 or else M (1) /= Open or else (M (3) and 16#FE#) /= 0 then
         return;
      end if;
      Length := Natural (M (6));
      if Length > M'Last - 6 then
         return;
      end if;
      At_Byte := 7 + Length;
      Read_Text (M, At_Byte, Shown.Provider);
      Read_Text (M, At_Byte, Shown.Method);
      Read_Text (M, At_Byte, Shown.Path);
      if At_Byte /= M'Last + 1 then
         return;
      end if;

      Result := Not_Valid;
      Route_OK := (case From is when Web => M (2) in 0 .. 1, when Model => M (2) = 2);
      if not Route_OK or else Length not in 1 .. Max_Host then
         return;
      end if;
      Shown.Via := (case M (2) is when 0 => By_Connect, when 1 => By_HTTP, when others => By_Model_Helper);
      Q.Host.Length := Length;
      for I in 1 .. Length loop
         Q.Host.Text (I) := Character'Val (M (7 + (I - 1)));
         pragma Loop_Invariant (Q.Host.Length = Length);
         pragma Loop_Invariant (for all J in 1 .. I => M (7 + (J - 1)) = Character'Pos (Q.Host.Text (J)));
      end loop;
      Q.Port := Port_Number (U16 (M, 4));
      Q.Must_Ask := (M (3) and 1) = 1;
      if Is_Valid (Q) then
         Result := Good;
      else
         Q := (From => From, others => <>);
      end if;
   end Read_Open;

end Gate.Open_Messages;
