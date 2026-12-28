package body Gate.Log with SPARK_Mode is

   procedure Append (L : in out Event_Log; E : Event) is
   begin
      L.Last := L.Last + 1;
      L.Items (L.Last mod Capacity) := E;
   end Append;

end Gate.Log;
