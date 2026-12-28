with Interfaces;    use Interfaces;
with Gate.Messages; use Gate.Messages;
with Gate.Rules;    use Gate.Rules;

--  New rules arrive as several messages: a begin, one for each rule, one for an upstream proxy and an end. They are
--  put together in a draft, which means nothing until it is complete.
package Gate.Rule_Messages with SPARK_Mode, Pure is

   type Draft is record
      Started : Boolean := False;
      Bad     : Boolean := False;   --  too many rules or a name that is too long; the end then rejects them all
      Rules   : Rule_Set;
   end record;

   type Progress is
     (More,        --  the draft goes on
      Complete,    --  its rules can be put in force
      Rejected,    --  complete, but not rules the gate takes
      Malformed);  --  not what MDE sends: end the link

   --  A rule message: type, list, flags, port (2), length of the pattern, pattern.
   Allow_List  : constant := 0;
   Deny_List   : constant := 1;
   Model_List  : constant := 2;
   Bypass_List : constant := 3;

   function Is_Rule_Message (M : Bytes) return Boolean is
     (M'First = 1 and then M'Last >= 6 and then M (1) = Rule_Item and then M (2) <= Bypass_List
      and then M'Last = 6 + Natural (M (6)));

   function Has_Star (M : Bytes) return Boolean is
     (M'Last >= 8 and then M (7) = Character'Pos ('*') and then M (8) = Character'Pos ('.'))
   with Pre => Is_Rule_Message (M);

   function Says (M : Bytes; P : Pattern) return Boolean is
     (P.Below = Has_Star (M)
      and then P.Host.Length = M'Last - (if P.Below then 8 else 6)
      and then (if P.Host.Length > 0 then
                  Has_Text (M, (if P.Below then 9 else 7), P.Host.Text (1 .. P.Host.Length))))
   with Pre => Is_Rule_Message (M);

   function Says (M : Bytes; R : Rule) return Boolean is
     (Says (M, R.Hosts) and then Natural (R.Port) = U16 (M, 4) and then R.May_Be_Local = ((M (3) and 1) = 1))
   with Pre => Is_Rule_Message (M);

   function Says (M : Bytes; E : Endpoint) return Boolean is
     (Says (M, Pattern'(Host => E.Host, Below => False)) and then Natural (E.Port) = U16 (M, 4))
   with Pre => Is_Rule_Message (M);

   --  The list has one more item, the one the message says, and is otherwise as it was.
   function Grew (Before, After : Rule_List; M : Bytes) return Boolean is
     (Before.Count < Max_Rules
      and then After.Count = Before.Count + 1
      and then Says (M, After.Items (After.Count))
      and then (for all I in 1 .. Before.Count => After.Items (I) = Before.Items (I)))
   with Ghost, Pre => Is_Rule_Message (M);
   function Grew (Before, After : Endpoint_List; M : Bytes) return Boolean is
     (Before.Count < Max_Models
      and then After.Count = Before.Count + 1
      and then Says (M, After.Items (After.Count))
      and then (for all I in 1 .. Before.Count => After.Items (I) = Before.Items (I)))
   with Ghost, Pre => Is_Rule_Message (M);
   function Grew (Before, After : Pattern_List; M : Bytes) return Boolean is
     (Before.Count < Max_Bypass
      and then After.Count = Before.Count + 1
      and then Says (M, After.Items (After.Count))
      and then (for all I in 1 .. Before.Count => After.Items (I) = Before.Items (I)))
   with Ghost, Pre => Is_Rule_Message (M);

   procedure Take (M : Bytes; D : in out Draft; Outcome : out Progress) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Message,
     Post =>
       --  Only a draft that began, met no problem and holds valid rules comes into force.
       (if Outcome = Complete then
          M (1) = Rules_End and then D'Old.Started and then not D'Old.Bad and then Is_Valid (D.Rules)
          and then D.Rules.Allow = D'Old.Rules.Allow and then D.Rules.Deny = D'Old.Rules.Deny
          and then D.Rules.Models = D'Old.Rules.Models and then D.Rules.Bypass = D'Old.Rules.Bypass
          and then D.Rules.Upstream = D'Old.Rules.Upstream)
       and then (if Outcome /= More then not D.Started)
       and then (if Outcome = More then D.Started and then M (1) in Rules_Begin | Rule_Item | Upstream)
       and then (if Outcome = More and then M (1) = Rules_Begin then
                   D.Rules.Allow.Count = 0 and then D.Rules.Deny.Count = 0 and then D.Rules.Models.Count = 0
                   and then D.Rules.Bypass.Count = 0 and then not D.Rules.Upstream.Used)
       --  Each rule message adds the rule it says to the list it says, and changes nothing else.
       and then (if Outcome = More and then M (1) = Rule_Item then
                   D'Old.Started
                   and then (if D'Old.Bad then D.Bad)
                   and then Is_Rule_Message (M)
                   and then
                     (if not D.Bad then
                        (if M (2) = Allow_List then Grew (D'Old.Rules.Allow, D.Rules.Allow, M)
                         else D.Rules.Allow = D'Old.Rules.Allow)
                        and then
                        (if M (2) = Deny_List then Grew (D'Old.Rules.Deny, D.Rules.Deny, M)
                         else D.Rules.Deny = D'Old.Rules.Deny)
                        and then
                        (if M (2) = Model_List then Grew (D'Old.Rules.Models, D.Rules.Models, M)
                         else D.Rules.Models = D'Old.Rules.Models)
                        and then
                        (if M (2) = Bypass_List then Grew (D'Old.Rules.Bypass, D.Rules.Bypass, M)
                         else D.Rules.Bypass = D'Old.Rules.Bypass)
                        and then D.Rules.Upstream = D'Old.Rules.Upstream))
       and then (if Outcome = More and then M (1) = Upstream then
                   D'Old.Started and then (if D'Old.Bad then D.Bad)
                   and then D.Rules.Allow = D'Old.Rules.Allow and then D.Rules.Deny = D'Old.Rules.Deny
                   and then D.Rules.Models = D'Old.Rules.Models and then D.Rules.Bypass = D'Old.Rules.Bypass);

end Gate.Rule_Messages;
