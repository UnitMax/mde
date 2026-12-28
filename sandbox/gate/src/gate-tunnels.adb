package body Gate.Tunnels with SPARK_Mode is

   procedure Put (T : in out Text; S : String) with
     Pre  => S'First = 1 and then S'Last in 0 .. Max_Credentials and then T.Length <= Max_Text - S'Last,
     Post => T.Length = T.Length'Old + S'Last
   is
   begin
      for I in S'Range loop
         T.Data (T.Length + I) := Character'Pos (S (I));
      end loop;
      T.Length := T.Length + S'Last;
   end Put;

   procedure New_Line (T : in out Text) with
     Pre => T.Length <= Max_Text - 2, Post => T.Length = T.Length'Old + 2
   is
   begin
      T.Data (T.Length + 1) := 13;
      T.Data (T.Length + 2) := 10;
      T.Length := T.Length + 2;
   end New_Line;

   --  "pypi.org:443", or "[::1]:443" for an IPv6 address.
   procedure Put_Target (T : in out Text; Host : Hostname; Port : Port_Number) with
     Pre  => T.Length <= Max_Text - 261,
     Post => T.Length in T.Length'Old + 1 .. T.Length'Old + 261
   is
      Is_IPv6 : constant Boolean := (for some I in 1 .. Host.Length => Host.Text (I) = ':');
      Rest    : Natural := Natural (Port);
      Divisor : Positive := 10_000;
      Begun   : Boolean := False;
      Digit   : Natural;
   begin
      if Is_IPv6 then
         Put (T, "[");
      end if;
      Put (T, Host.Text (1 .. Host.Length));
      if Is_IPv6 then
         Put (T, "]");
      end if;
      Put (T, ":");
      for Place in 1 .. 5 loop
         pragma Loop_Invariant (Divisor = (case Place is when 1 => 10_000, when 2 => 1_000, when 3 => 100,
                                                         when 4 => 10, when others => 1));
         pragma Loop_Invariant (Rest < Divisor * 10);
         pragma Loop_Invariant (T.Length in T.Length'Loop_Entry .. T.Length'Loop_Entry + Place - 1);
         Digit := Rest / Divisor;
         if Digit > 0 or else Begun or else Place = 5 then
            Put (T, [1 => Character'Val (Character'Pos ('0') + Digit)]);
            Begun := True;
         end if;
         Rest := Rest - Digit * Divisor;
         if Place < 5 then
            Divisor := Divisor / 10;
         end if;
      end loop;
   end Put_Target;

   function Tunnel_Request (Proxy : Upstream_Proxy; Host : Hostname; Port : Port_Number) return Text is
      T : Text;
   begin
      Put (T, "CONNECT ");
      Put_Target (T, Host, Port);
      Put (T, " HTTP/1.1");
      New_Line (T);
      Put (T, "Host: ");
      Put_Target (T, Host, Port);
      New_Line (T);
      if Proxy.Credentials_Length > 0 then
         Put (T, "Proxy-Authorization: ");
         Put (T, Proxy.Credentials (1 .. Proxy.Credentials_Length));
         New_Line (T);
      end if;
      New_Line (T);
      return T;
   end Tunnel_Request;

   function Digit_At (M : Bytes; At_Byte : Positive) return Natural is
     (if M (At_Byte) in Character'Pos ('0') .. Character'Pos ('9') then Natural (M (At_Byte)) - Character'Pos ('0')
      else 0)
   with Pre => At_Byte in M'Range, Post => Digit_At'Result <= 9;

   procedure Read_Reply (M : Bytes; Last : out Natural; Status : out Natural) is
   begin
      Last := 0;
      Status := 0;
      --  An empty line: a line's end, and right after it another one.
      for I in 2 .. M'Last loop
         if M (I) = 10 and then (M (I - 1) = 10 or else (M (I - 1) = 13 and then I > 2 and then M (I - 2) = 10)) then
            Last := I;
            exit;
         end if;
         pragma Loop_Invariant (Last = 0);
      end loop;
      if Says_Yes (M) then
         Status := 200;
      elsif M'Last >= 12 and then Has_Text (M, 1, "HTTP/1.") then
         Status := 100 * Digit_At (M, 10) + 10 * Digit_At (M, 11) + Digit_At (M, 12);
         if Status = 200 then
            Status := 0;
         end if;
      end if;
   end Read_Reply;

end Gate.Tunnels;
