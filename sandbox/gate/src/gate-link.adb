with Gate.Decisions; use Gate.Decisions;
with Gate.Hosts;     use Gate.Hosts;

package body Gate.Link with SPARK_Mode is

   Event_Room : constant := 1_100;   --  more than the longest event takes, or a question and the end of another

   ------------------------------------------------------------------ writing

   procedure Put_U8 (O : in out Out_Buffer; Value : Unsigned_8) with
     Pre => O.Count < Out_Size, Post => O.Count = O.Count'Old + 1
   is
   begin
      O.Count := O.Count + 1;
      O.Data (O.Count) := Value;
   end Put_U8;

   procedure Put_U16 (O : in out Out_Buffer; Value : Unsigned_16) with
     Pre => O.Count <= Out_Size - 2, Post => O.Count = O.Count'Old + 2
   is
   begin
      Put_U8 (O, Unsigned_8 (Shift_Right (Value, 8)));
      Put_U8 (O, Unsigned_8 (Value and 16#FF#));
   end Put_U16;

   procedure Put_U32 (O : in out Out_Buffer; Value : Unsigned_32) with
     Pre => O.Count <= Out_Size - 4, Post => O.Count = O.Count'Old + 4
   is
   begin
      Put_U16 (O, Unsigned_16 (Shift_Right (Value, 16)));
      Put_U16 (O, Unsigned_16 (Value and 16#FFFF#));
   end Put_U32;

   procedure Put_U64 (O : in out Out_Buffer; Value : Unsigned_64) with
     Pre => O.Count <= Out_Size - 8, Post => O.Count = O.Count'Old + 8
   is
   begin
      Put_U32 (O, Unsigned_32 (Shift_Right (Value, 32)));
      Put_U32 (O, Unsigned_32 (Value and 16#FFFF_FFFF#));
   end Put_U64;

   procedure Put_Text (O : in out Out_Buffer; Text : String) with
     Pre  => Text'First = 1 and then Text'Last in 0 .. 255 and then O.Count <= Out_Size - 1 - Text'Last,
     Post => O.Count = O.Count'Old + 1 + Text'Last
   is
   begin
      Put_U8 (O, Unsigned_8 (Text'Last));
      for I in Text'Range loop
         Put_U8 (O, Character'Pos (Text (I)));
         pragma Loop_Invariant (O.Count = O.Count'Loop_Entry + I);
      end loop;
   end Put_Text;

   --  A message starts with room for its length, which End_Message fills in.
   procedure Start_Message (O : in out Out_Buffer; Kind : Unsigned_8; At_Byte : out Natural) with
     Pre  => O.Count <= Out_Size - 3,
     Post => O.Count = O.Count'Old + 3 and then At_Byte = O.Count'Old
   is
   begin
      At_Byte := O.Count;
      Put_U16 (O, 0);
      Put_U8 (O, Kind);
   end Start_Message;

   procedure End_Message (O : in out Out_Buffer; At_Byte : Natural) with
     Pre  => At_Byte <= Out_Size - 3 and then O.Count >= At_Byte + 3 and then O.Count - At_Byte <= Event_Room,
     Post => O.Count = O.Count'Old
   is
      Size : constant Unsigned_16 := Unsigned_16 (O.Count - At_Byte - 2);
   begin
      O.Data (At_Byte + 1) := Unsigned_8 (Shift_Right (Size, 8));
      O.Data (At_Byte + 2) := Unsigned_8 (Size and 16#FF#);
   end End_Message;

   procedure Put_State (O : in out Out_Buffer; R : Rule_Set; S : Gate_State) with
     Pre => O.Count <= Out_Size - 256
   is
      At_Byte : Natural;
   begin
      Start_Message (O, Messages.State, At_Byte);
      Put_U64 (O, (if Is_In_Force (S) then R.Revision else 0));
      Put_U64 (O, S.Uploaded);
      End_Message (O, At_Byte);
   end Put_State;

   --  The host and what a question shows, at the end of an event and a question.
   procedure Put_Shown (O : in out Out_Buffer; Host : Hostname; Shown : Details) with
     Pre  => O.Count <= Out_Size - 1_022,
     Post => O.Count in O.Count'Old + 4 .. O.Count'Old + 1_022
   is
   begin
      Put_Text (O, Host.Text (1 .. Host.Length));
      Put_Text (O, Shown.Provider.Text (1 .. Shown.Provider.Length));
      Put_Text (O, Shown.Method.Text (1 .. Shown.Method.Length));
      Put_Text (O, Shown.Path.Text (1 .. Shown.Path.Length));
   end Put_Shown;

   --  Times go out as how long ago or how much longer, so that the two sides need not agree on the time of day.
   procedure Put_Event (O : in out Out_Buffer; E : Log.Event; Number : Sequence; S : Gate_State) with
     Pre  => O.Count <= Out_Size - Event_Room,
     Post => O.Count in O.Count'Old .. O.Count'Old + Event_Room
   is
      At_Byte : Natural;
   begin
      Start_Message (O, Messages.Event, At_Byte);
      Put_U64 (O, Unsigned_64 (Number));
      Put_U64 (O, (if S.Now > E.At_Time then Unsigned_64 (S.Now - E.At_Time) else 0));
      Put_U64 (O, E.ID);
      Put_U8 (O, Event_Kind'Pos (E.Kind));
      Put_U8 (O, Route'Pos (E.Shown.Via));
      Put_U8 (O, Boolean'Pos (E.Direct_Model));
      Put_U8 (O, Reason'Pos (E.Why));
      Put_U16 (O, Unsigned_16 (E.Detail));
      Put_U16 (O, Unsigned_16 (E.Port));
      Put_U64 (O, E.Sent);
      Put_U64 (O, E.Received);
      Put_U64 (O, S.Uploaded);
      Put_Shown (O, E.Host, E.Shown);
      End_Message (O, At_Byte);
   end Put_Event;

   procedure Put_Question (O : in out Out_Buffer; X : Connection; Now : Time) with
     Pre  => O.Count <= Out_Size - Event_Room,
     Post => O.Count in O.Count'Old .. O.Count'Old + Event_Room
   is
      At_Byte : Natural;
      Left    : constant Time := (if X.Deadline > Now then Time'Min (X.Deadline - Now, 600_000) else 0);
   begin
      Start_Message (O, Messages.Question, At_Byte);
      Put_U64 (O, X.ID);
      Put_U32 (O, Unsigned_32 (Left));
      Put_U8 (O, Route'Pos (X.Shown.Via));
      Put_U8 (O, Boolean'Pos (X.Direct_Model));
      Put_U16 (O, Unsigned_16 (X.Request.Port));
      Put_Shown (O, X.Request.Host, X.Shown);
      End_Message (O, At_Byte);
   end Put_Question;

   ------------------------------------------------------------------ messages from MDE

   --  Type, ID (8), 1 for yes.
   procedure Handle_Answer (L : in out Link_State; R : Rule_Set; S : in out Gate_State; M : Bytes) with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S) and then M'First = 1 and then M'Last = 10
               and then L.Output.Count <= Out_Size - 256,
     Post   => Is_Sound (R, S)
               and then L.In_Count = L'Old.In_Count
               and then S.Heard_At = S'Old.Heard_At
               and then (for all C in Slot =>
                           (if S.Connections (C).Said_Yes and then not S'Old.Connections (C).Said_Yes then
                              M (10) = 1
                              and then S'Old.Connections (C).Phase = Asking
                              and then U64 (M, 2) = S'Old.Connections (C).ID))
   is
      Taken   : Boolean;
      At_Byte : Natural;
   begin
      Take_Answer (R, S, U64 (M, 2), M (10) = 1, Taken);
      Start_Message (L.Output, Answer_Result, At_Byte);
      Put_U64 (L.Output, U64 (M, 2));
      Put_U8 (L.Output, Boolean'Pos (Taken));
      End_Message (L.Output, At_Byte);
   end Handle_Answer;

   --  Type, number of the request (4), port (2), bytes (8), host with its length in front.
   procedure Handle_External (L : in out Link_State; R : Rule_Set; S : in out Gate_State; M : Bytes) with
     Global => (Proof_In => (Is_Open, Reached_For)),
     Pre    => Is_Sound (R, S) and then M'First = 1 and then M'Last >= 16 and then M'Last = 16 + Natural (M (16))
               and then L.Output.Count <= Out_Size - 256,
     Post   => Is_Sound (R, S) and then Only_MDE_Could_Do_More (S'Old, S) and then L.In_Count = L'Old.In_Count
   is
      Host    : Hostname;
      Port    : constant Port_Number := Port_Number (U16 (M, 6));
      Size    : constant Unsigned_64 := U64 (M, 8);
      Why     : Reason := Invalid;
      At_Byte : Natural;
   begin
      if Natural (M (16)) <= Max_Host then
         Host.Length := Natural (M (16));
         for I in 1 .. Host.Length loop
            Host.Text (I) := Character'Val (M (16 + I));
            pragma Loop_Invariant (Host.Length = Natural (M (16)));
         end loop;
         if Port /= Any_Port and then Size <= 2 ** 26 and then Is_Host (Host) then
            Take_Reviewer_Request (R, S, Host, Port, Size, Why);
         end if;
      end if;
      Start_Message (L.Output, External_Result, At_Byte);
      for I in 2 .. 5 loop
         Put_U8 (L.Output, M (I));
         pragma Loop_Invariant (L.Output.Count = At_Byte + 2 + I);
      end loop;
      Put_U8 (L.Output, Reason'Pos (Why));
      End_Message (L.Output, At_Byte);
   end Handle_External;

   --  The end of a set of rules, which puts them in force.
   procedure Handle_Rules_End
     (L : in out Link_State; R : in out Rule_Set; S : in out Gate_State; M : Bytes; Lost : out Boolean)
   with
     Global => (In_Out => (World, Is_Open, Time_Is_Fresh), Proof_In => Reached_For),
     Pre    => Is_Sound (R, S) and then M'First = 1 and then M'Last in 1 .. Max_Message and then M (1) = Rules_End
               and then L.Output.Count <= Out_Size - 256,
     Post   => Is_Sound (R, S)
               and then L.In_Count = L'Old.In_Count
               and then (if R /= R'Old then Is_Valid (R))
               and then (for all C in Slot => (if S.Connections (C).Said_Yes then S'Old.Connections (C).Said_Yes))
   is
      Outcome : Progress;
      At_Byte : Natural;
   begin
      Take (M, L.Rules, Outcome);
      Lost := Outcome not in Complete | Rejected;
      if Outcome = Complete then
         Apply_Rules (R, S, L.Rules.Rules);
         Put_State (L.Output, R, S);
      elsif Outcome = Rejected then
         --  Rules the gate cannot take are not a reason to go on with the old ones.
         Revoke (R, S);
         Start_Message (L.Output, Rules_Rejected, At_Byte);
         Put_U64 (L.Output, L.Rules.Rules.Revision);
         Put_Text (L.Output, "the gate does not take these rules");
         End_Message (L.Output, At_Byte);
      end if;
      Forget_Credentials (L.Rules.Rules.Upstream);   --  the draft is done with
   end Handle_Rules_End;

   procedure Handle (L : in out Link_State; R : in out Rule_Set; S : in out Gate_State; M : Bytes; Lost : out Boolean)
   is
      Outcome : Progress;
   begin
      case M (1) is
         when Rules_Begin | Rule_Item | Messages.Upstream =>
            Take (M, L.Rules, Outcome);
            Lost := Outcome /= More;

         when Rules_End => Handle_Rules_End (L, R, S, M, Lost);

         when Alive =>
            Lost := M'Last /= 9;
            if not Lost then
               Keep_Alive (R, S, U64 (M, 2));
               Put_State (L.Output, R, S);
            end if;

         when Block =>
            Lost := M'Last /= 1;
            if not Lost then
               Revoke (R, S);
               Put_State (L.Output, R, S);
            end if;

         when Answer =>
            Lost := M'Last /= 10;
            if not Lost then
               Handle_Answer (L, R, S, M);
            end if;

         when External =>
            Lost := M'Last < 16 or else M'Last /= 16 + Natural (M (16));
            if not Lost then
               Handle_External (L, R, S, M);
            end if;

         when others => Lost := True;
      end case;
   end Handle;

   ------------------------------------------------------------------ the link itself

   procedure Forget (L : in out Link_State) with
     Post => L.Connected = L.Connected'Old and then L.In_Count = 0 and then L.Output.Count = 0
   is
   begin
      L.In_Count := 0;
      L.In_Data := [others => 0];
      L.Output.Count := 0;
      L.Rules.Started := False;
      Forget_Credentials (L.Rules.Rules.Upstream);
      L.Next := 1;
      L.Asked := [others => 0];
      L.Has_More := False;
   end Forget;

   procedure End_Link (L : in out Link_State) with Global => (In_Out => World) is
   begin
      Close_Link;
      L.Connected := False;
      Forget (L);
   end End_Link;

   procedure Take_Link (L : in out Link_State) is
      Taken   : Boolean;
      At_Byte : Natural;
   begin
      Accept_Link (Taken);
      if not Taken then
         return;
      end if;
      L.Connected := True;
      Forget (L);
      Start_Message (L.Output, Hello, At_Byte);
      Put_U8 (L.Output, Version);
      Put_U64 (L.Output, L.Run);
      End_Message (L.Output, At_Byte);
   end Take_Link;

   procedure Hear (L : in out Link_State; R : in out Rule_Set; S : in out Gate_State; Ready : Boolean) is
      Count  : Natural;
      Result : Outcome;
      Size   : Natural;
      Lost   : Boolean;
   begin
      if not L.Connected then
         return;
      end if;
      if Ready and then L.In_Count < In_Size then
         Receive_From_MDE (L.In_Data (L.In_Count + 1 .. In_Size), Count, Result);
         if Result = Over then
            End_Link (L);
            return;
         end if;
         L.In_Count := L.In_Count + Count;
      end if;
      while L.In_Count >= 2 and then L.Output.Count <= Out_Size - 256 loop
         pragma Loop_Invariant (Is_Sound (R, S));
         pragma Loop_Variant (Decreases => L.In_Count);
         Size := U16 (L.In_Data, 1);
         if Size not in 1 .. Max_Message then
            End_Link (L);
            return;
         end if;
         exit when L.In_Count < Size + 2;
         declare
            Length : constant Positive := Size;
            M      : constant Bytes (1 .. Length) := L.In_Data (3 .. Length + 2);
            Rest   : constant Natural := L.In_Count - Length - 2;
         begin
            L.In_Data (1 .. Rest) := L.In_Data (Length + 3 .. L.In_Count);
            L.In_Data (Rest + 1 .. L.In_Count) := [others => 0];   --  it may have been the proxy's password
            L.In_Count := Rest;
            Handle (L, R, S, M, Lost);
         end;
         if Lost then
            End_Link (L);
            return;
         end if;
      end loop;
   end Hear;

   procedure Speak (L : in out Link_State; R : Rule_Set; S : in out Gate_State) is
      pragma Unreferenced (R);   --  only its contract speaks of the rules
      Count   : Natural;
      Result  : Outcome;
      At_Byte : Natural;
   begin
      if not L.Connected then
         return;
      end if;

      --  There is always room left for answers to MDE.
      while L.Next <= S.Log.Last and then L.Output.Count <= Out_Size - 2 * Event_Room loop
         pragma Loop_Invariant (L.Next <= S.Log.Last);
         pragma Loop_Variant (Increases => L.Next);
         if S.Log.Last - L.Next >= Capacity then
            L.Next := S.Log.Last - Capacity + 1;   --  older ones, which an earlier link was sent, are gone
         end if;
         Put_Event (L.Output, S.Log.Items (L.Next mod Capacity), L.Next, S);
         exit when L.Next = Sequence'Last;
         L.Next := L.Next + 1;
      end loop;

      L.Has_More := L.Next <= S.Log.Last;
      if not L.Has_More then
         for C in Slot loop
            if L.Output.Count > Out_Size - 2 * Event_Room then
               L.Has_More := True;
               exit;
            end if;
            if L.Asked (C) /= 0
              and then (S.Connections (C).Phase /= Asking or else S.Connections (C).ID /= L.Asked (C))
            then
               Start_Message (L.Output, Question_Gone, At_Byte);
               Put_U64 (L.Output, L.Asked (C));
               End_Message (L.Output, At_Byte);
               L.Asked (C) := 0;
            end if;
            if S.Connections (C).Phase = Asking and then L.Asked (C) = 0 then
               Put_Question (L.Output, S.Connections (C), S.Now);
               L.Asked (C) := S.Connections (C).ID;
            end if;
         end loop;
      end if;

      if L.Output.Count > 0 then
         Send_To_MDE (L.Output.Data (1 .. L.Output.Count), Count, Result);
         if Result = Over then
            End_Link (L);
            return;
         end if;
         L.Output.Data (1 .. L.Output.Count - Count) := L.Output.Data (Count + 1 .. L.Output.Count);
         L.Output.Count := L.Output.Count - Count;
      end if;
      --  Everything written so far is on its way to MDE.
      if L.Output.Count = 0 and then L.Next - 1 > S.Log.Read and then L.Next - 1 <= S.Log.Last then
         S.Log.Read := L.Next - 1;
      end if;
   end Speak;

end Gate.Link;
