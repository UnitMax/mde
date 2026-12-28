with Gate.Service;

--  The program. Its one argument, for tests, is the folder of the socket files instead of /run/mde.
procedure Gate_Main with SPARK_Mode, Always_Terminates => False is
begin
   Gate.Service.Run;
end Gate_Main;
