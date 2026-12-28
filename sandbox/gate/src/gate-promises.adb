--  Hints for the prover. A statement with nothing to say here follows from the contracts alone.
package body Gate.Promises with SPARK_Mode is

   procedure Nothing_Without_Permission (R : Rule_Set; Q : Request; Said_Yes : Boolean) is null;
   procedure Deny_Always_Wins (R : Rule_Set; Q : Request; Said_Yes : Boolean) is null;
   procedure Local_Addresses_Stay_Closed (R : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) is null;
   procedure Model_Hosts_Are_Reserved (R : Rule_Set; Q : Request; Said_Yes : Boolean) is null;
   procedure Model_Helper_Reaches_Only_Models (R : Rule_Set; Q : Request; Said_Yes : Boolean) is null;
   procedure Allowed_Hosts_Are_Allowed (R : Rule_Set; Q : Request) is null;

   procedure Every_Use_Is_Permitted (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes) is
      pragma Annotate (GNATprove, Unhide_Info, "Expression_Function_Body", Allows);
   begin
      null;
   end Every_Use_Is_Permitted;

   procedure One_Local_Address_Closes_The_Name (R : Rule_Set; S : Gate_State; C : Slot) is
      pragma Annotate (GNATprove, Unhide_Info, "Expression_Function_Body", Allows);
   begin
      null;
   end One_Local_Address_Closes_The_Name;

   procedure The_Proxy_Has_To_Agree (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) is
      pragma Annotate (GNATprove, Unhide_Info, "Expression_Function_Body", Allows);
   begin
      null;
   end The_Proxy_Has_To_Agree;

   procedure The_Proxy_Is_Asked_For_That_Host (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes) is null;
   procedure Silence_Means_Stop (R : Rule_Set; S : Gate_State; C : Slot; Data : Bytes) is null;
   procedure No_Early_Lookups (R : Rule_Set; S : Gate_State; C : Slot) is null;
   procedure The_Upload_Limit_Is_Exact (R : Rule_Set; S : Gate_State; C : Slot; Count : Unsigned_64) is null;
   procedure Nothing_Leaves_Unseen (R : Rule_Set; S : Gate_State; C : Slot) is null;

   --  Patterns that are the same match the same hosts.
   procedure Same_Matches (A, B : Pattern; Host : Hostname) with
     Pre  => Same (A, B),
     Post => Matches (A, Host) = Matches (B, Host)
   is
   begin
      pragma Assert (A.Host.Length = B.Host.Length);
      pragma Assert (for all I in 1 .. A.Host.Length => A.Host.Text (I) = B.Host.Text (I));
   end Same_Matches;

   procedure Kept_Connections_Are_Still_Permitted
     (Old_Rules, New_Rules : Rule_Set; Q : Request; Said_Yes : Boolean)
   is
   begin
      for I in 1 .. Old_Rules.Deny.Count loop
         Same_Matches (Old_Rules.Deny.Items (I).Hosts, New_Rules.Deny.Items (I).Hosts, Q.Host);
         pragma Loop_Invariant
           (for all J in 1 .. I => Matches (Old_Rules.Deny.Items (J), Q) = Matches (New_Rules.Deny.Items (J), Q));
      end loop;
      pragma Assert (not Is_Denied (New_Rules, Q));

      for I in 1 .. Old_Rules.Models.Count loop
         Same_Matches ((Old_Rules.Models.Items (I).Host, False), (New_Rules.Models.Items (I).Host, False), Q.Host);
         pragma Loop_Invariant
           (for all J in 1 .. I => Same (Old_Rules.Models.Items (J).Host, Q.Host)
              = Same (New_Rules.Models.Items (J).Host, Q.Host));
      end loop;
      pragma Assert (Is_Model_Host (Old_Rules, Q) = Is_Model_Host (New_Rules, Q));
      pragma Assert (Is_Model_Endpoint (Old_Rules, Q) = Is_Model_Endpoint (New_Rules, Q));

      for I in 1 .. Old_Rules.Bypass.Count loop
         Same_Matches (Old_Rules.Bypass.Items (I), New_Rules.Bypass.Items (I), Q.Host);
         pragma Loop_Invariant
           (for all J in 1 .. I =>
              Matches (Old_Rules.Bypass.Items (J), Q.Host) = Matches (New_Rules.Bypass.Items (J), Q.Host));
      end loop;

      --  The first rule that matched is still there, and in its old place if it allows local addresses.
      for I in 1 .. Old_Rules.Allow.Count loop
         if Matches (Old_Rules.Allow.Items (I), Q) then
            for J in 1 .. New_Rules.Allow.Count loop
               if Same (Old_Rules.Allow.Items (I), New_Rules.Allow.Items (J)) then
                  Same_Matches (Old_Rules.Allow.Items (I).Hosts, New_Rules.Allow.Items (J).Hosts, Q.Host);
                  pragma Assert (Matches (New_Rules.Allow.Items (J), Q));
                  pragma Assert (Has_Allow_Rule (New_Rules, Q));
                  exit;
               end if;
               pragma Loop_Invariant
                 (for all K in 1 .. J => not Same (Old_Rules.Allow.Items (I), New_Rules.Allow.Items (K)));
            end loop;
            pragma Assert (Has_Allow_Rule (New_Rules, Q));
            if Old_Rules.Allow.Items (I).May_Be_Local then
               for K in 1 .. I loop
                  Same_Matches (Old_Rules.Allow.Items (K).Hosts, New_Rules.Allow.Items (K).Hosts, Q.Host);
                  pragma Loop_Invariant
                    (for all L in 1 .. K =>
                       Matches (Old_Rules.Allow.Items (L), Q) = Matches (New_Rules.Allow.Items (L), Q));
               end loop;
               pragma Assert (Has_Local_Rule (New_Rules, Q));
            end if;
            exit;
         end if;
         pragma Loop_Invariant (for all J in 1 .. I => not Matches (Old_Rules.Allow.Items (J), Q));
      end loop;
   end Kept_Connections_Are_Still_Permitted;

end Gate.Promises;
