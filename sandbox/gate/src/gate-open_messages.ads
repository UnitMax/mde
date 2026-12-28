with Interfaces;    use Interfaces;
with Gate.Messages; use Gate.Messages;
with Gate.Log;      use Gate.Log;
with Gate.Rules;    use Gate.Rules;

--  A helper asks for a connection with one message: type, route, flags (1: ask the person), port (2), then host,
--  provider, method and path, each with its length in front.
package Gate.Open_Messages with SPARK_Mode, Pure is

   Max_Open : constant := 5 + 4 * 256;

   type Read_Result is
     (Good,
      Not_Valid,    --  read, but not a request the gate takes
      Malformed);   --  not what a helper sends

   --  From is who sent it, by the socket file it came through. Nothing in the message can say so.
   procedure Read_Open (M : Bytes; From : Helper; Q : out Request; Shown : out Details; Result : out Read_Result) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Message,
     Post =>
       (if Result = Good then
          Is_Valid (Q)
          and then Q.From = From
          and then M (1) = Open
          and then M'Last > 6
          and then Q.Must_Ask = ((M (3) and 1) = 1)
          and then Natural (Q.Port) = U16 (M, 4)
          and then Q.Host.Length = Natural (M (6))
          and then Q.Host.Length <= M'Last - 6
          and then Has_Text (M, 7, Q.Host.Text (1 .. Q.Host.Length))
        else
          Q = (From => From, others => <>));

end Gate.Open_Messages;
