with Interfaces;     use Interfaces;
with Gate.Addresses; use Gate.Addresses;
with Gate.Hosts;     use Gate.Hosts;
with Gate.Messages;  use Gate.Messages;

--  Questions to the DNS server and what its answers say.
package Gate.DNS with SPARK_Mode, Pure is

   type Address_Kind is (IPv4, IPv6);

   Max_Addresses : constant := 32;
   type Address_Array is array (Positive range 1 .. Max_Addresses) of Address;

   --  The addresses of one name. When there are more than fit, the rest is left out but still looked at.
   type Address_List is record
      Count      : Natural range 0 .. Max_Addresses := 0;
      Items      : Address_Array := [others => [others => 0]];
      Some_Local : Boolean := False;   --  at least one of all of them is local
   end record;

   procedure Add (L : in out Address_List; A : Address) with
     Post => L.Some_Local = (L'Old.Some_Local or else Is_Local (A))
             and then L.Count >= L'Old.Count;

   --  The same list with the IPv4 addresses first: a sandbox seldom has a way out over IPv6.
   function IPv4_First (L : Address_List) return Address_List with
     Post => (if L.Some_Local then IPv4_First'Result.Some_Local);

   Header       : constant := 12;
   Max_Question : constant := Header + Max_Host + 2 + 4 + 11;
   type DNS_Question is record
      Length : Natural range 0 .. Max_Question := 0;
      Data   : Bytes (1 .. Max_Question) := [others => 0];
   end record;

   --  The one message the gate sends a DNS server: which addresses of this kind has Name? The name's text follows the
   --  header, with the length of each label in place of the dot before it.
   function Question_For (Name : Hostname; Wanted : Address_Kind; ID : Unsigned_16) return DNS_Question with
     Pre  => Is_Name (Name),
     Post => Question_For'Result.Length = Header + Name.Length + 2 + 4 + 11
             and then (for all I in 1 .. Name.Length =>
                         (if Name.Text (I) /= '.' then
                            Question_For'Result.Data (Header + 1 + I) = Character'Pos (Name.Text (I))));

   Max_Answer : constant := 1_500;

   --  Adds the addresses in M to Found, if M is an answer to Q. A name that does not exist has none.
   procedure Read_Answer
     (M : Bytes; Q : DNS_Question; Wanted : Address_Kind; Found : in out Address_List; Is_Answer : out Boolean)
   with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Answer and then Q.Length >= Header + 1 + 2 + 4 + 11,
     Post => (if Found'Old.Some_Local then Found.Some_Local)
             and then (if not Is_Answer then Found = Found'Old)
             --  It carries the number of the question and repeats it word for word.
             and then (if Is_Answer then
                         M'Last >= Q.Length - 11
                         and then M (1) = Q.Data (1) and then M (2) = Q.Data (2)
                         and then (for all I in Header + 1 .. Q.Length - 11 => M (I) = Q.Data (I)));

end Gate.DNS;
