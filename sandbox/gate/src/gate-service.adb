with Gate.Core;  use Gate.Core;
with Gate.Link;  use Gate.Link;
with Gate.Log;   use Gate.Log;
with Gate.Net;   use Gate.Net;
with Gate.Rules; use Gate.Rules;
with Gate.State; use Gate.State;

package body Gate.Service with SPARK_Mode, Refined_State => (Memory => (Current_Rules, State, Buffers, MDE)) is

   Current_Rules : Rule_Set;
   State         : Gate_State;
   Buffers       : Buffer_Array;
   MDE           : Link_State;

   Longest_Wait : constant Time := 5_000;

   function Is_Ready return Boolean is (Is_Sound (Current_Rules, State)) with
     Refined_Global => (Input => (Current_Rules, State, Net.Is_Open, Net.Reached_For));

   --  What the loop waits for, and for how long at most.
   procedure Plan (Wanted : out Readiness; At_Most : out Time) with
     Global => (Input => (State, Buffers, MDE))
   is
      Has_Free_Slot : Boolean := False;

      procedure Not_After (Moment : Time) with
        Global => (Input => State, In_Out => At_Most)
      is
      begin
         At_Most := Time'Min (At_Most, (if Moment > State.Now then Moment - State.Now else 0));
      end Not_After;

   begin
      Wanted := (others => <>);
      At_Most := (if Has_Message (MDE) then 0 else Longest_Wait);
      if State.In_Force and then State.Heard_At <= Time'Last - Lease then
         Not_After (State.Heard_At + Lease);
      end if;
      Wanted.New_Link := True;
      Wanted.Link_Read := MDE.Connected and then MDE.In_Count < In_Size;
      Wanted.Link_Write := MDE.Connected and then (MDE.Output.Count > 0 or else MDE.Has_More);
      for C in Slot loop
         case State.Connections (C).Phase is
            when Free =>
               Has_Free_Slot := True;
            when Reading | Asking =>
               Wanted.Helper_Read (C) := True;
               Not_After (State.Connections (C).Deadline);
            when Looking_Up =>
               Wanted.Helper_Read (C) := True;
               Wanted.DNS_Read (C) := True;
               Not_After (State.Connections (C).Deadline);
               Not_After (State.Connections (C).Ask_Again);
            when Tunnelling =>
               Wanted.Helper_Read (C) := True;
               Wanted.Remote_Write (C) := not State.Connections (C).Is_Asked;
               Wanted.Remote_Read (C) := True;
               Not_After (State.Connections (C).Deadline);
            when Connecting =>
               Wanted.Helper_Read (C) := True;
               Wanted.Remote_Write (C) := True;
               Not_After (State.Connections (C).Deadline);
            when Relaying =>
               Wanted.Helper_Read (C) := Is_Empty (Buffers (C).Up);
               Wanted.Remote_Write (C) := not Is_Empty (Buffers (C).Up);
               Wanted.Remote_Read (C) := Is_Empty (Buffers (C).Down);
               Wanted.Helper_Write (C) := not Is_Empty (Buffers (C).Down);
            when Ready | Closed | Ending => null;
         end case;
      end loop;
      Wanted.New_Web := Has_Free_Slot;
      Wanted.New_Model := Has_Free_Slot;
   end Plan;

   procedure Run is
      Wanted  : Readiness;
      Ready   : Readiness;
      At_Most : Time;
   begin
      Net.Start (MDE.Run, State.Computer);
      loop
         pragma Loop_Invariant (Is_Sound (Current_Rules, State));
         Plan (Wanted, At_Most);
         pragma Warnings (Off, "*Time_Is_Fresh*", Reason => "the clock is read again before it matters");
         Net.Wait (Wanted, At_Most, Ready);
         pragma Warnings (On, "*Time_Is_Fresh*");

         --  Time and MDE come first, so that silence and Block count before anything else is sent.
         Pass_Time (Current_Rules, State);
         Hear (MDE, Current_Rules, State, Ready.Link_Read);
         if not State.In_Force and then Current_Rules.Upstream.Credentials_Length > 0 then
            Forget_Credentials (Current_Rules.Upstream);   --  nothing is permitted, so nothing needs it
         end if;

         for C in Slot loop
            pragma Loop_Invariant (Is_Sound (Current_Rules, State));
            if Ready.Helper_Read (C) then
               Hear_Helper (Current_Rules, State, Buffers, C);
            end if;
            if Ready.DNS_Read (C) then
               Hear_DNS (Current_Rules, State, C);
            end if;
            if Ready.Remote_Write (C) then
               Serve_Remote (Current_Rules, State, Buffers, C);
            end if;
            if Ready.Remote_Read (C) then
               Hear_Remote (Current_Rules, State, Buffers, C);
            end if;
            if Ready.Helper_Write (C) then
               Serve_Helper (Current_Rules, State, Buffers, C);
            end if;
         end loop;

         --  New ones come last: a slot that was just freed must not be taken for the one that was ready.
         if Ready.New_Web then
            Take_Helper (Current_Rules, State, Buffers, Web);
         end if;
         if Ready.New_Model then
            Take_Helper (Current_Rules, State, Buffers, Model);
         end if;
         if Ready.New_Link then
            Take_Link (MDE);
         end if;
         Speak (MDE, Current_Rules, State);
      end loop;
   end Run;

end Gate.Service;
