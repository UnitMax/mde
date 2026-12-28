with Interfaces;     use Interfaces;
with Gate.Addresses; use Gate.Addresses;
with Gate.Hosts;     use Gate.Hosts;

--  The rules as MDE sends them, and what they mean. Everything the proof says about permissions is said with the
--  definitions in this file, so this is the file to read with care.
package Gate.Rules with SPARK_Mode, Pure is

   ------------------------------------------------------------------ the data

   type Port_Number is range 0 .. 65_535;
   Any_Port : constant Port_Number := 0;

   --  "pypi.org", or with Below every name below it ("*.pypi.org").
   type Pattern is record
      Host  : Hostname;
      Below : Boolean := False;
   end record;

   type Rule is record
      Hosts        : Pattern;
      Port         : Port_Number := Any_Port;
      May_Be_Local : Boolean := False;   --  "private" in MDE
   end record;

   type Endpoint is record
      Host : Hostname;
      Port : Port_Number := Any_Port;
   end record;

   Max_Rules  : constant := 500;
   Max_Models : constant := 100;
   Max_Bypass : constant := 500;

   type Rule_Array is array (Positive range 1 .. Max_Rules) of Rule;
   type Rule_List is record
      Count : Natural range 0 .. Max_Rules := 0;
      Items : Rule_Array;
   end record;

   type Endpoint_Array is array (Positive range 1 .. Max_Models) of Endpoint;
   type Endpoint_List is record
      Count : Natural range 0 .. Max_Models := 0;
      Items : Endpoint_Array;
   end record;

   type Pattern_Array is array (Positive range 1 .. Max_Bypass) of Pattern;
   type Pattern_List is record
      Count : Natural range 0 .. Max_Bypass := 0;
      Items : Pattern_Array;
   end record;

   Max_Credentials : constant := 16_384;
   type Upstream_Proxy is record
      Used               : Boolean := False;
      Server             : Endpoint;
      --  The value of its Proxy-Authorization header; empty sends none.
      Credentials_Length : Natural range 0 .. Max_Credentials := 0;
      Credentials        : String (1 .. Max_Credentials) := [others => ' '];
   end record;

   --  Overwrites the proxy's password.
   procedure Forget_Credentials (P : in out Upstream_Proxy) with
     Post => P.Used = P'Old.Used and then P.Server = P'Old.Server and then P.Credentials_Length = 0
             and then (for all C of P.Credentials => C = ' ');

   type Rule_Set is record
      Revision     : Unsigned_64 := 0;
      Allow        : Rule_List;
      Deny         : Rule_List;
      Models       : Endpoint_List;            --  the only destinations of the model helper
      Upstream     : Upstream_Proxy;
      Bypass       : Pattern_List;             --  reached without the upstream proxy
      Ask_Seconds  : Natural range 0 .. 600 := 0;   --  how long a question waits; 0 never asks
      Upload_Limit : Unsigned_64 := 0;         --  0 is no limit
      Direct       : Boolean := False;         --  "Direct model access"
   end record;

   --  Which helper asks. The gate knows it by the socket file the request came through.
   type Helper is (Web, Model);

   type Request is record
      From     : Helper := Web;
      Host     : Hostname;
      Port     : Port_Number := Any_Port;
      Must_Ask : Boolean := False;   --  the model helper: ask the person even though the endpoint is theirs
   end record;

   ------------------------------------------------------------------ what the rules mean

   function Matches (P : Pattern; Host : Hostname) return Boolean is
     (if P.Below then Is_Below (Host, P.Host) else Same (Host, P.Host));

   function Matches (R : Rule; Q : Request) return Boolean is
     ((R.Port = Any_Port or else R.Port = Q.Port) and then Matches (R.Hosts, Q.Host));

   function Is_Denied (R : Rule_Set; Q : Request) return Boolean is
     (for some I in 1 .. R.Deny.Count => Matches (R.Deny.Items (I), Q));

   function Has_Allow_Rule (R : Rule_Set; Q : Request) return Boolean is
     (for some I in 1 .. R.Allow.Count => Matches (R.Allow.Items (I), Q));

   --  The first allow rule that matches says whether the host may be local.
   function Has_Local_Rule (R : Rule_Set; Q : Request) return Boolean is
     (for some I in 1 .. R.Allow.Count =>
        R.Allow.Items (I).May_Be_Local
        and then Matches (R.Allow.Items (I), Q)
        and then (for all J in 1 .. I - 1 => not Matches (R.Allow.Items (J), Q)));

   function Is_Model_Endpoint (R : Rule_Set; Q : Request) return Boolean is
     (for some I in 1 .. R.Models.Count =>
        R.Models.Items (I).Port = Q.Port and then Same (R.Models.Items (I).Host, Q.Host));

   --  On any port.
   function Is_Model_Host (R : Rule_Set; Q : Request) return Boolean is
     (for some I in 1 .. R.Models.Count => Same (R.Models.Items (I).Host, Q.Host));

   --  The rule everything rests on. Said_Yes: the person said yes to this very request.
   function Is_Permitted (R : Rule_Set; Q : Request; Said_Yes : Boolean) return Boolean is
     (not Is_Denied (R, Q)
      and then
        (case Q.From is
           when Web   => (R.Direct or else not Is_Model_Host (R, Q))
                         and then (Has_Allow_Rule (R, Q) or else Said_Yes),
           when Model => Is_Model_Endpoint (R, Q) and then (Said_Yes or else not Q.Must_Ask)));

   function May_Be_Local (R : Rule_Set; Q : Request) return Boolean is
     (case Q.From is
         when Web   => Has_Local_Rule (R, Q),
         when Model => Is_Model_Endpoint (R, Q));

   --  A direct connection to one address.
   function May_Connect (R : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) return Boolean is
     (Is_Permitted (R, Q, Said_Yes) and then (May_Be_Local (R, Q) or else not Is_Local (To)));

   function Goes_Upstream (R : Rule_Set; Host : Hostname) return Boolean is
     (R.Upstream.Used and then (for all I in 1 .. R.Bypass.Count => not Matches (R.Bypass.Items (I), Host)));

   ------------------------------------------------------------------ which rules the gate takes

   --  "*." needs a domain with a dot, so that nobody can allow all of "*.com".
   function Is_Valid (P : Pattern) return Boolean is
     (Is_Host (P.Host)
      and then (if P.Below then
                  not Address_In (P.Host).Found
                  and then (for some I in 1 .. P.Host.Length => P.Host.Text (I) = '.')));

   function Is_Valid (E : Endpoint) return Boolean is (E.Port /= Any_Port and then Is_Host (E.Host));

   function Is_Valid (R : Rule_Set) return Boolean is
     ((for all I in 1 .. R.Allow.Count => Is_Valid (R.Allow.Items (I).Hosts))
      and then (for all I in 1 .. R.Deny.Count => Is_Valid (R.Deny.Items (I).Hosts))
      and then (for all I in 1 .. R.Models.Count => Is_Valid (R.Models.Items (I)))
      and then (for all I in 1 .. R.Bypass.Count => Is_Valid (R.Bypass.Items (I)))
      and then (if R.Upstream.Used then
                  Is_Valid (R.Upstream.Server)
                  and then (for all I in 1 .. R.Upstream.Credentials_Length =>
                              R.Upstream.Credentials (I) in ' ' .. '~')));

   function Is_Valid (Q : Request) return Boolean is
     (Q.Port /= Any_Port and then Is_Host (Q.Host) and then (if Q.Must_Ask then Q.From = Model));

end Gate.Rules;
