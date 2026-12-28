package body Gate.Decisions with SPARK_Mode is

   function Decide (R : Rule_Set; Q : Request; Said_Yes : Boolean) return Decision is

      function Ask_Or_Refuse (Why : Reason; Direct_Model : Boolean := False) return Decision is
        (if R.Ask_Seconds > 0 and then not Said_Yes
         then (Verdict => Ask, Why => None, May_Be_Local => False, Direct_Model => Direct_Model)
         else (Verdict => Refuse, Why => Why, May_Be_Local => False, Direct_Model => Direct_Model));

   begin
      if Is_Denied (R, Q) then
         return (Verdict => Refuse, Why => Deny_Rule, others => False);
      end if;

      if Q.From = Model then
         if not Is_Model_Endpoint (R, Q) then
            return (Verdict => Refuse, Why => Not_Model, others => False);
         elsif Q.Must_Ask and then not Said_Yes then
            return Ask_Or_Refuse (Not_Inference);
         end if;
         return (Verdict => Allow, Why => None, May_Be_Local => True, Direct_Model => False);
      end if;

      --  Even a yes does not open a model host: MDE turns direct access on first.
      if not R.Direct and then Is_Model_Host (R, Q) then
         return Ask_Or_Refuse (Model_Host, Direct_Model => True);
      end if;

      for I in 1 .. R.Allow.Count loop
         if Matches (R.Allow.Items (I), Q) then
            return (Verdict => Allow, Why => None, May_Be_Local => R.Allow.Items (I).May_Be_Local,
                    Direct_Model => False);
         end if;
         pragma Loop_Invariant (for all J in 1 .. I => not Matches (R.Allow.Items (J), Q));
      end loop;
      if Said_Yes then
         return (Verdict => Allow, Why => None, others => False);
      end if;
      return Ask_Or_Refuse (Not_Allowed);
   end Decide;

end Gate.Decisions;
