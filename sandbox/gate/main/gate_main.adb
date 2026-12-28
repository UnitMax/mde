with Gate.Service;

--  The program. Its arguments are for tests; see Start in gate-net.adb.
procedure Gate_Main with SPARK_Mode, Always_Terminates => False is
begin
   Gate.Service.Run;
end Gate_Main;
