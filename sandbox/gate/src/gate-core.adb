with Gate.Addresses;     use Gate.Addresses;
with Gate.Open_Messages; use Gate.Open_Messages;
with Gate.Promises;

package body Gate.Core with SPARK_Mode is

   Reading_Time : constant Time := 10_000;   --  for a helper to say what it wants
   Connect_Time : constant Time := 15_000;

   function Later (Now, Wait : Time) return Time is (if Now > Time'Last - Wait then Time'Last else Now + Wait) with
     Pre => Wait <= 600_000;

   --  Counters stop at their end instead of starting again.
   function Plus (Value, More : Unsigned_64) return Unsigned_64 is
     (if Value > Unsigned_64'Last - More then Unsigned_64'Last else Value + More)
   with Post => Plus'Result >= Value;

   --  One slot changed, and nothing about it that only MDE can change. The log and the clock may have moved on.
   function Changes_Only (Before, After : Gate_State; C : Slot) return Boolean is
     (After.In_Force = Before.In_Force
      and then After.Heard_At = Before.Heard_At
      and then After.Now >= Before.Now
      and then After.Uploaded >= Before.Uploaded
      and then After.Last_ID >= Before.Last_ID
      and then (for all D in Slot => (if D /= C then After.Connections (D) = Before.Connections (D)))
      and then (if After.Connections (C).Said_Yes then
                  Before.Connections (C).Said_Yes
                  and then After.Connections (C).ID = Before.Connections (C).ID
                  and then After.Connections (C).Request = Before.Connections (C).Request))
   with Ghost;

   --  What Decide permits is allowed to an address that is not local or may be.
   procedure Show_Allowed (R : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) with
     Ghost,
     Pre  => Decide (R, Q, Said_Yes).Verdict = Allow
             and then not Goes_Upstream (R, Q.Host)
             and then (Decide (R, Q, Said_Yes).May_Be_Local or else not Is_Local (To))
             and then Address_In (Q.Host) = (Found => True, Value => To),
     Post => Allows (R, Q, Said_Yes, To)
   is
      pragma Annotate (GNATprove, Unhide_Info, "Expression_Function_Body", Allows);
   begin
      null;
   end Show_Allowed;

   --  Rules that only add keep what was allowed.
   procedure Show_Still_Allowed (R, New_Rules : Rule_Set; Q : Request; Said_Yes : Boolean; To : Address) with
     Ghost,
     Pre  => Only_Adds (R, New_Rules) and then Allows (R, Q, Said_Yes, To),
     Post => Allows (New_Rules, Q, Said_Yes, To)
   is
      pragma Annotate (GNATprove, Unhide_Info, "Expression_Function_Body", Allows);
   begin
      Promises.Kept_Connections_Are_Still_Permitted (R, New_Rules, Q, Said_Yes);
   end Show_Still_Allowed;

   procedure Log_Connection (L : in out Event_Log; X : Connection; Now : Time; Kind : Event_Kind; Why : Reason) with
     Pre  => Is_Sound (L) and then Has_Room (L),
     Post => Is_Sound (L)
             and then L.Last = L'Old.Last + 1
             and then L.Read = L'Old.Read
             and then (if Kind = Allow_Event then Is_Logged (L, X))
   is
   begin
      Append
        (L,
         (Kind => Kind, At_Time => Now, ID => X.ID, Host => X.Request.Host, Port => X.Request.Port,
          Shown => X.Shown, Direct_Model => X.Direct_Model, Why => Why, Sent => X.Sent, Received => X.Received));
      pragma Assert (L.Items (L.Last mod Capacity).Kind = Kind);
   end Log_Connection;

   procedure Say_Refused (C : Slot; Why : Reason) with Global => (In_Out => World) is
      Count  : Natural;
      Result : Outcome;
   begin
      --  A helper that does not take these few bytes sees the socket close instead.
      pragma Warnings (Off, "*is set by*but not used*", Reason => "nothing depends on whether it arrived");
      Send_To_Helper (C, [0, 4, Refused, Reason'Pos (Why), 0, 0], Count, Result);
      pragma Warnings (On, "*is set by*but not used*");
   end Say_Refused;

   --  Ends a request that was not written down as opened.
   procedure Refuse (R : Rule_Set; S : in out Gate_State; C : Slot; Why : Reason) with
     Global => (In_Out => World, Proof_In => (Is_Open, Opened_For)),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase in Reading | Asking,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C) and then S.Connections (C).Phase = Free
               and then S.Now = S'Old.Now and then S.Last_ID = S'Old.Last_ID
   is
   begin
      if not Is_Half_Full (S.Log) then
         Log_Connection (S.Log, S.Connections (C), S.Now, Block_Event, Why);
      end if;
      Say_Refused (C, Why);
      Close_Helper (C);
      S.Connections (C).Phase := Free;
      S.Connections (C).Said_Yes := False;
   end Refuse;

   --  Ends one that did not even become a request.
   procedure Drop (R : Rule_Set; S : in out Gate_State; C : Slot) with
     Global => (In_Out => World, Proof_In => (Is_Open, Opened_For)),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Reading,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C) and then S.Connections (C).Phase = Free
               and then S.Now = S'Old.Now
   is
   begin
      Close_Helper (C);
      S.Connections (C).Phase := Free;
      S.Connections (C).Said_Yes := False;
   end Drop;

   --  Writes the end down and frees the slot. While MDE is so far behind that there is no room, the slot stays.
   procedure Note_End (R : Rule_Set; S : in out Gate_State; C : Slot) with
     Global => (Proof_In => (Is_Open, Opened_For)),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Ending,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C) and then S.Connections (C).Phase in Ending | Free
               and then S.Now = S'Old.Now
   is
   begin
      if Has_Room (S.Log) then
         Log_Connection (S.Log, S.Connections (C), S.Now, End_Event, S.Connections (C).Why);
         S.Connections (C).Phase := Free;
         S.Connections (C).Said_Yes := False;
      end if;
   end Note_End;

   --  Ends a connection that was written down as opened.
   procedure Finish (R : Rule_Set; S : in out Gate_State; C : Slot; Why : Reason; Abort_It : Boolean) with
     Global => (In_Out => (World, Is_Open), Proof_In => Opened_For),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase in Connecting | Relaying | Closed,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C) and then S.Connections (C).Phase in Ending | Free
               and then S.Now = S'Old.Now
   is
   begin
      if Uses_Network (S.Connections (C).Phase) then
         Close (C, Abort_It);
      end if;
      --  A helper that was not told "opened" yet gets the reason.
      if S.Connections (C).Phase in Connecting | Closed then
         Say_Refused (C, Why);
      end if;
      Close_Helper (C);
      S.Connections (C).Why := Why;
      S.Connections (C).Phase := Ending;
      Note_End (R, S, C);
   end Finish;

   --  The rules permit the request, so it is written down and opened. Only here does the gate open anything.
   procedure Open_Connection (R : Rule_Set; S : in out Gate_State; C : Slot; To : Address) with
     Global => (In_Out => (World, Is_Open, Opened_For, Time_Is_Fresh)),
     Pre    => Is_Sound (R, S)
               and then Time_Is_Fresh
               and then Is_In_Force (S)
               and then not Is_Half_Full (S.Log)
               and then S.Connections (C).Phase in Reading | Asking
               and then S.Connections (C).ID <= S.Last_ID
               and then Opened_For (C) /= S.Connections (C).ID
               and then Allows (R, S.Connections (C).Request, S.Connections (C).Said_Yes, To),
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      Started : Boolean;
   begin
      S.Connections (C).To := To;
      S.Connections (C).Phase := Ready;
      Log_Connection (S.Log, S.Connections (C), S.Now, Allow_Event, None);
      Connect (R, S, C, Started);
      if Started then
         S.Connections (C).Phase := Connecting;
         S.Connections (C).Deadline := Later (S.Now, Connect_Time);
      else
         S.Connections (C).Phase := Closed;
         Finish (R, S, C, Decisions.Connect, Abort_It => True);
      end if;
   end Open_Connection;

   --  Decides about a request with the rules in force right now, and acts on it.
   procedure Consider (R : Rule_Set; S : in out Gate_State; C : Slot) with
     Global => (In_Out => (World, Is_Open, Opened_For), Output => Time_Is_Fresh),
     Pre    => Is_Sound (R, S)
               and then S.Connections (C).Phase in Reading | Asking
               and then S.Connections (C).ID <= S.Last_ID
               and then Opened_For (C) /= S.Connections (C).ID,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      D : Decision;
      P : Parsed;
   begin
      Read_Clock (S.Now);
      if not Is_In_Force (S) then
         Refuse (R, S, C, Paused);
      elsif Is_Half_Full (S.Log) then
         Refuse (R, S, C, Log_Full);
      elsif Upload_Left (R, S) = 0 then
         Refuse (R, S, C, Upload_Limit);
      else
         D := Decide (R, S.Connections (C).Request, S.Connections (C).Said_Yes);
         S.Connections (C).Direct_Model := D.Direct_Model;
         case D.Verdict is
            when Refuse => Refuse (R, S, C, D.Why);

            when Ask =>
               Log_Connection (S.Log, S.Connections (C), S.Now, Ask_Event, None);
               S.Connections (C).Phase := Asking;
               S.Connections (C).Deadline := Later (S.Now, Time (R.Ask_Seconds) * 1_000);

            when Allow =>
               P := Address_In (S.Connections (C).Request.Host);
               if Goes_Upstream (R, S.Connections (C).Request.Host) then
                  Refuse (R, S, C, Decisions.Upstream);   --  TO DO with the upstream part
               elsif not P.Found then
                  Refuse (R, S, C, Lookup);               --  TO DO with the DNS part
               elsif Is_Local (P.Value) and then not D.May_Be_Local then
                  Refuse (R, S, C, Local_Address);
               else
                  Show_Allowed
                    (R, S.Connections (C).Request, S.Connections (C).Said_Yes, P.Value);
                  Open_Connection (R, S, C, P.Value);
               end if;
         end case;
      end if;
   end Consider;

   --  Writes down, once, that the upload limit is reached.
   procedure Note_Limit (R : Rule_Set; S : in out Gate_State) with
     Global => (Proof_In => (Is_Open, Opened_For)),
     Pre    => Is_Sound (R, S),
     Post   => Is_Sound (R, S)
               and then S.In_Force = S'Old.In_Force
               and then S.Heard_At = S'Old.Heard_At
               and then S.Now = S'Old.Now
               and then S.Uploaded = S'Old.Uploaded
               and then S.Last_ID >= S'Old.Last_ID
               and then (for all C in Slot => S.Connections (C) = S'Old.Connections (C))
   is
   begin
      if Upload_Left (R, S) = 0 and then not S.Limit_Noted and then Has_Room (S.Log)
        and then S.Last_ID < Unsigned_64'Last
      then
         S.Last_ID := S.Last_ID + 1;
         Append
           (S.Log,
            (Kind => Limit_Event, At_Time => S.Now, ID => S.Last_ID, Why => Upload_Limit, Sent => S.Uploaded,
             others => <>));
         S.Limit_Noted := True;
      end if;
   end Note_Limit;

   ------------------------------------------------------------------ what MDE says

   procedure Revoke (R : Rule_Set; S : in out Gate_State) is
      Before : constant Gate_State := S with Ghost;
   begin
      for C in Slot loop
         case S.Connections (C).Phase is
            when Asking              => Refuse (R, S, C, Rules_Changed);
            when Connecting          => Finish (R, S, C, Rules_Changed, Abort_It => True);
            when Relaying            => Finish (R, S, C, None, Abort_It => True);
            when Ready               => S.Connections (C).Phase := Free;   --  never seen between events
            when Free | Reading | Closed | Ending => null;
         end case;
         pragma Loop_Invariant (Is_Sound (R, S));
         pragma Loop_Invariant (Only_MDE_Could_Do_More (Before, S));
         pragma Loop_Invariant (S.In_Force = Before.In_Force and then S.Now = Before.Now);
         pragma Loop_Invariant
           (for all D in Slot'First .. C =>
              not Is_Open (D) and then S.Connections (D).Phase not in Asking | Ready | Connecting | Relaying);
      end loop;
      S.In_Force := False;
   end Revoke;

   procedure Apply_Rules (R : in out Rule_Set; S : in out Gate_State; New_Rules : Rule_Set) is
      Before : constant Gate_State := S with Ghost;
   begin
      Read_Clock (S.Now);
      if not (Is_In_Force (S) and then Only_Adds (R, New_Rules)) then
         Revoke (R, S);
      else
         for C in Slot loop
            if Uses_Network (S.Connections (C).Phase) then
               Show_Still_Allowed
                 (R, New_Rules, S.Connections (C).Request, S.Connections (C).Said_Yes, S.Connections (C).To);
            end if;
            pragma Loop_Invariant
              (for all D in Slot'First .. C =>
                 (if Uses_Network (S.Connections (D).Phase) then Is_Allowed (New_Rules, S.Connections (D))));
         end loop;
      end if;
      R := New_Rules;
      S.In_Force := True;
      S.Heard_At := S.Now;
      if Upload_Left (R, S) > 0 then
         S.Limit_Noted := False;
      end if;
      pragma Assert (S.Now >= Before.Now);
   end Apply_Rules;

   procedure Keep_Alive (R : Rule_Set; S : in out Gate_State; Revision : Unsigned_64) is
   begin
      Read_Clock (S.Now);
      if Is_In_Force (S) and then R.Revision = Revision then
         S.Heard_At := S.Now;
      end if;
   end Keep_Alive;

   procedure Take_Answer (R : Rule_Set; S : in out Gate_State; ID : Unsigned_64; Yes : Boolean; Taken : out Boolean) is
   begin
      Taken := False;
      if not Is_In_Force (S) then
         return;
      end if;
      for C in Slot loop
         if S.Connections (C).Phase = Asking and then S.Connections (C).ID = ID
           and then S.Now < S.Connections (C).Deadline
         then
            Taken := True;
            if Yes then
               S.Connections (C).Said_Yes := True;
               Consider (R, S, C);
            else
               Refuse (R, S, C, Denied);
            end if;
            return;
         end if;
      end loop;
   end Take_Answer;

   procedure Take_Reviewer_Request
     (R : Rule_Set; S : in out Gate_State; Host : Hostname; Port : Port_Number; Size : Unsigned_64; Why : out Reason)
   is
      Q : constant Request := (Model, Host, Port, False);
      E : Log.Event := (Kind => Block_Event, At_Time => S.Now, ID => 0, Host => Host, Port => Port,
                    Shown => (Via => By_Reviewer, others => <>), others => <>);
   begin
      if not Is_In_Force (S) then
         Why := Paused;
      elsif Is_Denied (R, Q) then
         Why := Deny_Rule;
      elsif not Is_Model_Host (R, Q) then
         Why := Not_Model;
      elsif Size > Upload_Left (R, S) or else S.Uploaded > Unsigned_64'Last - Size then
         Why := Upload_Limit;
      elsif Is_Half_Full (S.Log) or else S.Last_ID = Unsigned_64'Last then
         Why := Log_Full;
      else
         Why := None;
      end if;
      if S.Last_ID < Unsigned_64'Last then
         S.Last_ID := S.Last_ID + 1;
      end if;
      E.ID := S.Last_ID;
      if Why /= None then
         if not Is_Half_Full (S.Log) then
            E.Why := Why;
            Append (S.Log, E);
         end if;
         return;
      end if;
      E.Kind := Allow_Event;
      Append (S.Log, E);
      S.Uploaded := S.Uploaded + Size;
      E.Kind := End_Event;
      E.Sent := Size;
      Append (S.Log, E);
      Note_Limit (R, S);
   end Take_Reviewer_Request;

   ------------------------------------------------------------------ what happens without MDE

   procedure Pass_Time (R : Rule_Set; S : in out Gate_State) is
      Before : constant Gate_State := S with Ghost;
   begin
      Read_Clock (S.Now);
      if not Is_In_Force (S) then
         Revoke (R, S);
      end if;
      for C in Slot loop
         if S.Connections (C).Phase = Ending then
            Note_End (R, S, C);
         elsif S.Now >= S.Connections (C).Deadline then
            case S.Connections (C).Phase is
               when Reading    => Drop (R, S, C);
               when Asking     => Refuse (R, S, C, No_Answer);
               when Connecting => Finish (R, S, C, Decisions.Connect, Abort_It => True);
               when others     => null;
            end case;
         end if;
         pragma Loop_Invariant (Is_Sound (R, S));
         pragma Loop_Invariant (Only_MDE_Could_Do_More (Before, S));
         pragma Loop_Invariant (S.In_Force = S'Loop_Entry.In_Force and then S.Now = S'Loop_Entry.Now);
         pragma Loop_Invariant (if not S.In_Force then Is_All_Closed (S));
      end loop;
      Note_Limit (R, S);
   end Pass_Time;

   procedure Take_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; From : Helper) is
      pragma Unreferenced (R);   --  only its contract speaks of the rules
      Taken : Boolean;
   begin
      for C in Slot loop
         if S.Connections (C).Phase = Free then
            Accept_Helper (From, C, Taken);
            if Taken then
               S.Connections (C) :=
                 (Phase => Reading, Request => (From => From, others => <>),
                  Deadline => Later (S.Now, Reading_Time), others => <>);
               B (C).Up.First := 1;
               B (C).Up.Last := 0;
               B (C).Down.First := 1;
               B (C).Down.Last := 0;
            end if;
            return;
         end if;
      end loop;
   end Take_Helper;

   --  A helper's whole message is there. Early: it sent more than that before it was told that it may.
   procedure Begin_Request (R : Rule_Set; S : in out Gate_State; C : Slot; M : Bytes; Early : Boolean) with
     Global => (In_Out => (World, Is_Open, Opened_For, Time_Is_Fresh)),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Reading
               and then M'First = 1 and then M'Last in 1 .. Max_Open,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      Q      : Request;
      Shown  : Details;
      Result : Read_Result;
      Active : Natural := 0;
   begin
      Read_Open (M, S.Connections (C).Request.From, Q, Shown, Result);
      if Result = Malformed or else S.Last_ID = Unsigned_64'Last then
         Drop (R, S, C);
         return;
      end if;
      S.Last_ID := S.Last_ID + 1;
      S.Connections (C).ID := S.Last_ID;
      S.Connections (C).Said_Yes := False;
      S.Connections (C).Request := Q;
      if Result = Good then
         S.Connections (C).Shown := Shown;
      else
         --  What was sent is not a destination, so it is not shown as one.
         S.Connections (C).Shown := (Via => Shown.Via, others => <>);
      end if;

      for D in Slot loop
         if S.Connections (D).Phase not in Free | State.Reading then
            Active := Active + 1;
         end if;
         pragma Loop_Invariant (Active <= Natural (D));
      end loop;
      if Active >= Max_Active then
         Refuse (R, S, C, Busy);
      elsif Result = Not_Valid then
         Refuse (R, S, C, Invalid);
      elsif Early then
         Refuse (R, S, C, Helper_Left);
      else
         Consider (R, S, C);
      end if;
   end Begin_Request;

   procedure Read_Request (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open, Opened_For, Time_Is_Fresh)),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Reading,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      Up     : Buffer renames B (C).Up;
      Count  : Natural;
      Result : Outcome;
      Length : Natural;
   begin
      if Up.Last = Buffer_Size then
         Drop (R, S, C);
         return;
      end if;
      Receive_From_Helper (C, Up.Data (Up.Last + 1 .. Buffer_Size), Count, Result);
      if Result = Over then
         Drop (R, S, C);
         return;
      end if;
      Up.Last := Up.Last + Count;
      if Up.Last < 2 then
         return;
      end if;
      Length := U16 (Up.Data, 1);
      if Length not in 1 .. Max_Open then
         Drop (R, S, C);
      elsif Up.Last >= Length + 2 then
         declare
            Size  : constant Positive := Length;
            M     : constant Bytes (1 .. Size) := Up.Data (3 .. Size + 2);
            Early : constant Boolean := Up.Last > Length + 2;
         begin
            Up.First := 1;
            Up.Last := 0;
            Begin_Request (R, S, C, M, Early);
         end;
      end if;
   end Read_Request;

   --  Sends what is permitted right now and fits the upload limit. Only here does the gate send anything outside.
   procedure Send_Up (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Opened_For),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Relaying,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      Up     : Buffer renames B (C).Up;
      Size   : Positive;
      Count  : Natural;
      Result : Outcome;
   begin
      if Is_Empty (Up) then
         return;
      end if;
      Read_Clock (S.Now);
      if not Is_In_Force (S) then
         return;   --  Pass_Time ends the connection
      end if;
      if Upload_Left (R, S) = 0 then
         Finish (R, S, C, None, Abort_It => False);
         return;
      end if;
      Size := Up.Last - Up.First + 1;
      if Unsigned_64 (Size) > Upload_Left (R, S) then
         Size := Positive (Upload_Left (R, S));
      end if;
      Send (R, S, C, Up.Data (Up.First .. Up.First + Size - 1), Count, Result);
      S.Uploaded := Plus (S.Uploaded, Unsigned_64 (Count));
      S.Connections (C).Sent := Plus (S.Connections (C).Sent, Unsigned_64 (Count));
      Up.First := Up.First + Count;
      Note_Limit (R, S);
      if Result = Over then
         Finish (R, S, C, None, Abort_It => False);
      end if;
   end Send_Up;

   procedure Send_Down (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) with
     Global => (In_Out => (World, Is_Open), Proof_In => Opened_For),
     Pre    => Is_Sound (R, S) and then S.Connections (C).Phase = Relaying,
     Post   => Is_Sound (R, S) and then Changes_Only (S'Old, S, C)
   is
      Down   : Buffer renames B (C).Down;
      Count  : Natural;
      Result : Outcome;
   begin
      if Is_Empty (Down) then
         return;
      end if;
      Send_To_Helper (C, Down.Data (Down.First .. Down.Last), Count, Result);
      Down.First := Down.First + Count;
      if Result = Over then
         Finish (R, S, C, None, Abort_It => False);
      end if;
   end Send_Down;

   procedure Hear_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) is
      Count  : Natural;
      Result : Outcome;
   begin
      case S.Connections (C).Phase is
         when Reading => Read_Request (R, S, B, C);

         --  While it waits a helper has nothing to say, so it left or spoke too early.
         when Asking     => Refuse (R, S, C, Helper_Left);
         when Connecting => Finish (R, S, C, Helper_Left, Abort_It => True);

         when Relaying =>
            if Is_Empty (B (C).Up) then
               Receive_From_Helper (C, B (C).Up.Data, Count, Result);
               if Result = Over then
                  Finish (R, S, C, None, Abort_It => False);
               else
                  B (C).Up.First := 1;
                  B (C).Up.Last := Count;
                  Send_Up (R, S, B, C);
               end if;
            end if;

         when Free | Ready | Closed | Ending => null;
      end case;
   end Hear_Helper;

   procedure Serve_Remote (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) is
      Connected : Boolean;
      Count     : Natural;
      Result    : Outcome;
   begin
      if S.Connections (C).Phase = Relaying then
         Send_Up (R, S, B, C);
      elsif S.Connections (C).Phase = Connecting then
         Finish_Connect (C, Connected);
         if not Connected then
            Finish (R, S, C, Decisions.Connect, Abort_It => True);
            return;
         end if;
         Send_To_Helper (C, [0, 1, Opened], Count, Result);
         S.Connections (C).Phase := Relaying;
         if Result /= Done or else Count /= 3 then
            Finish (R, S, C, None, Abort_It => False);
         end if;
      end if;
   end Serve_Remote;

   procedure Hear_Remote (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) is
      Count  : Natural;
      Result : Outcome;
   begin
      if S.Connections (C).Phase = Relaying and then Is_Empty (B (C).Down) then
         Receive (C, B (C).Down.Data, Count, Result);
         if Result = Over then
            Finish (R, S, C, None, Abort_It => False);
         else
            B (C).Down.First := 1;
            B (C).Down.Last := Count;
            S.Connections (C).Received := Plus (S.Connections (C).Received, Unsigned_64 (Count));
            Send_Down (R, S, B, C);
         end if;
      end if;
   end Hear_Remote;

   procedure Serve_Helper (R : Rule_Set; S : in out Gate_State; B : in out Buffer_Array; C : Slot) is
   begin
      if S.Connections (C).Phase = Relaying then
         Send_Down (R, S, B, C);
      end if;
   end Serve_Helper;

end Gate.Core;
