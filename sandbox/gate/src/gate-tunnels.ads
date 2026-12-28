with Interfaces;    use Interfaces;
with Gate.Hosts;    use Gate.Hosts;
with Gate.Messages; use Gate.Messages;
with Gate.Rules;    use Gate.Rules;

--  What the gate says to an upstream proxy, and what the proxy answers. The gate writes the request itself, so that a
--  faulty helper cannot name another host.
package Gate.Tunnels with SPARK_Mode, Pure is

   Max_Text : constant := 17_100;
   type Text is record
      Length : Natural range 0 .. Max_Text := 0;
      Data   : Bytes (1 .. Max_Text) := [others => 0];
   end record;

   --  CONNECT pypi.org:443 HTTP/1.1
   --  Host: pypi.org:443
   --  Proxy-Authorization: ...
   --  (and an empty line)
   function Tunnel_Request (Proxy : Upstream_Proxy; Host : Hostname; Port : Port_Number) return Text with
     Post => Tunnel_Request'Result.Length > 0;

   --  Data is what follows the first Sent bytes of T.
   function Is_Part_Of (Data : Bytes; Sent : Natural; T : Text) return Boolean is
     (Sent <= T.Length
      and then Data'Length <= T.Length - Sent
      and then Data = T.Data (Sent + 1 .. Sent + Data'Length))
   with Pre => Data'Length > 0;

   --  Whether the first line says that the proxy did what it was asked.
   function Says_Yes (M : Bytes) return Boolean is
     (M'Last >= 13
      and then Has_Text (M, 1, "HTTP/1.")
      and then M (9) = Character'Pos (' ')
      and then Has_Text (M, 10, "200")
      and then M (13) in Character'Pos (' ') | 13 | 10)
   with Pre => M'First = 1 and then M'Last in 1 .. Max_Message;

   --  Looks for the end of the proxy's answer, an empty line. Last is 0 while it is not there.
   procedure Read_Reply (M : Bytes; Last : out Natural; Status : out Natural) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Message,
     Post => Last <= M'Last and then Status <= 999 and then (Status = 200) = Says_Yes (M);

end Gate.Tunnels;
