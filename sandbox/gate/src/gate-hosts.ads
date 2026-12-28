with Gate.Addresses; use Gate.Addresses;

--  Host names as the gate compares them: lower case, no dot at the end, addresses in their one usual spelling.
package Gate.Hosts with SPARK_Mode, Pure is

   Max_Host : constant := 253;
   subtype Host_Length is Natural range 0 .. Max_Host;

   type Hostname is record
      Length : Host_Length := 0;
      Text   : String (1 .. Max_Host) := [others => ' '];
   end record;

   function Same (A, B : Hostname) return Boolean is
     (A.Text (1 .. A.Length) = B.Text (1 .. B.Length));

   --  "files.pypi.org" is below "pypi.org". "pypi.org" itself and "evilpypi.org" are not.
   function Is_Below (Host, Domain : Hostname) return Boolean is
     (Host.Length > Domain.Length + 1
      and then Host.Text (Host.Length - Domain.Length) = '.'
      and then Host.Text (Host.Length - Domain.Length + 1 .. Host.Length) = Domain.Text (1 .. Domain.Length));

   subtype Letter_Or_Digit is Character with
     Static_Predicate => Letter_Or_Digit in 'a' .. 'z' | '0' .. '9' | '_';

   --  Labels of 1 to 63 characters with dots between them, none with a '-' at either end.
   function Is_Name (Host : Hostname) return Boolean is
     (Host.Length > 0
      and then Host.Text (1) in Letter_Or_Digit
      and then Host.Text (Host.Length) in Letter_Or_Digit
      and then (for all I in 2 .. Host.Length - 1 =>
                  (case Host.Text (I) is
                     when 'a' .. 'z' | '0' .. '9' | '_' | '-' => True,
                     when '.'                                 =>
                       Host.Text (I - 1) in Letter_Or_Digit and then Host.Text (I + 1) in Letter_Or_Digit,
                     when others                              => False))
      and then (for all I in 1 .. Host.Length - 63 => (for some J in I .. I + 63 => Host.Text (J) = '.')));

   --  How an address is written. This is the only spelling the gate takes.
   function Image (A : Address) return Hostname with
     Post => Image'Result.Length in 2 .. 39;

   type Parsed is record
      Found : Boolean := False;
      Value : Address := [others => 0];
   end record;

   --  The address a host is written as, if it is one. The result is written out again and compared, so a mistake in
   --  reading can only turn an address away, never swap it for another.
   function Address_In (Host : Hostname) return Parsed with
     Post => (if Address_In'Result.Found then Same (Image (Address_In'Result.Value), Host));

   function Is_Host (Host : Hostname) return Boolean is
     (Is_Name (Host) or else Address_In (Host).Found);

end Gate.Hosts;
