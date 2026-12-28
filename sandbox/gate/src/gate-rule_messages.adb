with Gate.Hosts; use Gate.Hosts;

package body Gate.Rule_Messages with SPARK_Mode is

   procedure Read_Host (M : Bytes; At_Byte : Position; Length : Host_Length; Host : out Hostname) with
     Pre  => M'First = 1 and then M'Last <= Max_Message and then At_Byte <= M'Last + 1
             and then Length <= M'Last - At_Byte + 1,
     Post => Host.Length = Length
             and then (if Length > 0 then Has_Text (M, At_Byte, Host.Text (1 .. Length)))
   is
   begin
      Host := (Length => Length, Text => [others => ' ']);
      for I in 1 .. Length loop
         Host.Text (I) := Character'Val (M (At_Byte + (I - 1)));
         pragma Loop_Invariant (Host.Length = Length);
         pragma Loop_Invariant
           (for all J in 1 .. I => M (At_Byte + (J - 1)) = Character'Pos (Host.Text (J)));
      end loop;
   end Read_Host;

   procedure Read_Rule (M : Bytes; R : out Rule; Fits : out Boolean) with
     Pre  => Is_Rule_Message (M),
     Post => (if Fits then Says (M, R))
   is
      Start : constant Position := (if Has_Star (M) then 9 else 7);
   begin
      R := (Hosts => <>, Port => Port_Number (U16 (M, 4)), May_Be_Local => (M (3) and 1) = 1);
      R.Hosts.Below := Has_Star (M);
      Fits := M'Last - Start + 1 <= Max_Host;
      if Fits then
         Read_Host (M, Start, M'Last - Start + 1, R.Hosts.Host);
      end if;
   end Read_Rule;

   procedure Add_Rule (M : Bytes; D : in out Draft) with
     Pre  => Is_Rule_Message (M),
     Post =>
       D.Started = D'Old.Started
       and then (if D'Old.Bad then D.Bad)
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
            and then D.Rules.Upstream = D'Old.Rules.Upstream)
   is
      R    : Rule;
      Fits : Boolean;
   begin
      Read_Rule (M, R, Fits);
      if not Fits then
         D.Bad := True;
         return;
      end if;
      case M (2) is
         when Allow_List =>
            if D.Rules.Allow.Count = Max_Rules then
               D.Bad := True;
            else
               D.Rules.Allow.Count := D.Rules.Allow.Count + 1;
               D.Rules.Allow.Items (D.Rules.Allow.Count) := R;
            end if;
         when Deny_List =>
            if D.Rules.Deny.Count = Max_Rules then
               D.Bad := True;
            else
               D.Rules.Deny.Count := D.Rules.Deny.Count + 1;
               D.Rules.Deny.Items (D.Rules.Deny.Count) := R;
            end if;
         when Model_List =>
            if D.Rules.Models.Count = Max_Models or else R.Hosts.Below then
               D.Bad := True;
            else
               D.Rules.Models.Count := D.Rules.Models.Count + 1;
               D.Rules.Models.Items (D.Rules.Models.Count) := (R.Hosts.Host, R.Port);
            end if;
         when others =>
            if D.Rules.Bypass.Count = Max_Bypass then
               D.Bad := True;
            else
               D.Rules.Bypass.Count := D.Rules.Bypass.Count + 1;
               D.Rules.Bypass.Items (D.Rules.Bypass.Count) := R.Hosts;
            end if;
      end case;
   end Add_Rule;

   --  Type, port (2), length of the host, host, length of the credentials (2), credentials.
   procedure Set_Upstream (M : Bytes; Proxy : out Upstream_Proxy; Well_Formed, Fits : out Boolean) with
     Pre  => M'First = 1 and then M'Last in 1 .. Max_Message,
     Post => (if Well_Formed and then Fits then
                Proxy.Used and then M'Last >= 6 and then Natural (Proxy.Server.Port) = U16 (M, 2)
                and then Proxy.Server.Host.Length = Natural (M (4))
                and then M'Last = 6 + Proxy.Server.Host.Length + Proxy.Credentials_Length
                and then Has_Text (M, 5, Proxy.Server.Host.Text (1 .. Proxy.Server.Host.Length))
                and then (if Proxy.Credentials_Length > 0 then
                            Has_Text (M, 7 + Proxy.Server.Host.Length,
                                      Proxy.Credentials (1 .. Proxy.Credentials_Length))))
   is
      Host_Bytes, Rest : Natural;
   begin
      Proxy := (Used => True, others => <>);
      Well_Formed := False;
      Fits := False;
      if M'Last < 6 then
         return;
      end if;
      Host_Bytes := Natural (M (4));
      if M'Last < 6 + Host_Bytes then
         return;
      end if;
      Rest := U16 (M, 5 + Host_Bytes);
      if M'Last /= 6 + Host_Bytes + Rest then
         return;
      end if;
      Well_Formed := True;
      Fits := Host_Bytes <= Max_Host;
      if not Fits then
         return;
      end if;
      Proxy.Server.Port := Port_Number (U16 (M, 2));
      Read_Host (M, 5, Host_Bytes, Proxy.Server.Host);
      Proxy.Credentials_Length := Rest;
      for I in 1 .. Rest loop
         Proxy.Credentials (I) := Character'Val (M (6 + Host_Bytes + I));
         pragma Loop_Invariant
           (for all J in 1 .. I => M (6 + Host_Bytes + J) = Character'Pos (Proxy.Credentials (J)));
      end loop;
   end Set_Upstream;

   procedure Take (M : Bytes; D : in out Draft; Outcome : out Progress) is
   begin
      Outcome := Malformed;
      case M (1) is
         when Rules_Begin =>
            if M'Last = 9 then
               D.Started := True;
               D.Bad := False;
               D.Rules.Revision := U64 (M, 2);
               D.Rules.Allow.Count := 0;
               D.Rules.Deny.Count := 0;
               D.Rules.Models.Count := 0;
               D.Rules.Bypass.Count := 0;
               D.Rules.Upstream.Used := False;
               Outcome := More;
            end if;

         when Rule_Item =>
            if D.Started and then Is_Rule_Message (M) then
               Add_Rule (M, D);
               Outcome := More;
            end if;

         when Upstream =>
            if D.Started then
               declare
                  Well_Formed, Fits : Boolean;
               begin
                  Set_Upstream (M, D.Rules.Upstream, Well_Formed, Fits);
                  if Well_Formed then
                     D.Bad := D.Bad or else not Fits;
                     Outcome := More;
                  end if;
               end;
            end if;

         --  Type, revision (8), seconds to ask (2), flags, upload limit (8).
         when Rules_End =>
            if D.Started and then M'Last = 20 and then U64 (M, 2) = D.Rules.Revision and then D.Rules.Revision /= 0
            then
               D.Rules.Direct := (M (12) and 1) = 1;
               D.Rules.Upload_Limit := U64 (M, 13);
               if U16 (M, 10) > 600 then
                  D.Bad := True;
               else
                  D.Rules.Ask_Seconds := U16 (M, 10);
               end if;
               Outcome := (if not D.Bad and then Is_Valid (D.Rules) then Complete else Rejected);
            end if;

         when others => null;
      end case;
      if Outcome /= More then
         D.Started := False;
      end if;
   end Take;

end Gate.Rule_Messages;
