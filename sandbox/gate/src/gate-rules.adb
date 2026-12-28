package body Gate.Rules with SPARK_Mode is

   procedure Forget_Credentials (P : in out Upstream_Proxy) is
   begin
      P.Credentials_Length := 0;
      P.Credentials := [others => ' '];
   end Forget_Credentials;

end Gate.Rules;
