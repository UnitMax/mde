with Interfaces; use Interfaces;

--  The bytes the parts of a sandbox send each other: a two-byte length, then that many bytes, of which the first is
--  the message's type. Numbers have their highest byte first. sandbox/proxy/testdata/wire.json has examples.
package Gate.Messages with SPARK_Mode, Pure is

   Max_Message : constant := 16_384;

   --  A message without its length.
   subtype Position is Positive range 1 .. 65_536;
   type Bytes is array (Position range <>) of Unsigned_8;

   --  Types, from MDE to the gate.
   Rules_Begin : constant := 16#01#;
   Rule_Item   : constant := 16#02#;
   Upstream    : constant := 16#03#;
   Rules_End   : constant := 16#04#;
   Alive       : constant := 16#05#;
   Block       : constant := 16#06#;
   Answer      : constant := 16#07#;
   External    : constant := 16#08#;
   --  From a helper to the gate: one for each connection, first and only.
   Open        : constant := 16#21#;
   --  From the gate to MDE.
   Hello           : constant := 16#41#;
   State           : constant := 16#42#;
   Rules_Rejected  : constant := 16#43#;
   Event           : constant := 16#44#;
   Question        : constant := 16#45#;
   Question_Gone   : constant := 16#46#;
   Answer_Result   : constant := 16#47#;
   External_Result : constant := 16#48#;
   --  From the gate to a helper, once. After Opened the socket carries only the connection's own bytes.
   Opened      : constant := 16#61#;
   Refused     : constant := 16#62#;

   function U16 (M : Bytes; At_Byte : Positive) return Natural is
     (Natural (M (At_Byte)) * 256 + Natural (M (At_Byte + 1)))
   with
     Pre  => At_Byte in M'Range and then At_Byte < M'Last,
     Post => U16'Result <= 65_535;

   function U64 (M : Bytes; At_Byte : Positive) return Unsigned_64 is
     (Shift_Left (Unsigned_64 (M (At_Byte)), 56) or Shift_Left (Unsigned_64 (M (At_Byte + 1)), 48)
      or Shift_Left (Unsigned_64 (M (At_Byte + 2)), 40) or Shift_Left (Unsigned_64 (M (At_Byte + 3)), 32)
      or Shift_Left (Unsigned_64 (M (At_Byte + 4)), 24) or Shift_Left (Unsigned_64 (M (At_Byte + 5)), 16)
      or Shift_Left (Unsigned_64 (M (At_Byte + 6)), 8) or Unsigned_64 (M (At_Byte + 7)))
   with Pre => At_Byte in M'Range and then M'Last - At_Byte >= 7;

   --  Whether the message has this text from At_Byte on.
   function Has_Text (M : Bytes; At_Byte : Positive; Text : String) return Boolean is
     (for all I in Text'Range => M (At_Byte + (I - Text'First)) = Character'Pos (Text (I)))
   with Pre => Text'First = 1 and then Text'Last <= Max_Message and then At_Byte in M'Range
               and then Text'Last <= M'Last - At_Byte + 1;

end Gate.Messages;
