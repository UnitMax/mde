with Gate.Net;

--  The gate's one loop: it waits, and then deals with everything that happened, one thing at a time.
package Gate.Service with SPARK_Mode, Abstract_State => Memory, Initializes => Memory is

   function Is_Ready return Boolean with Ghost, Global => (Input => (Memory, Net.Is_Open, Net.Reached_For));

   procedure Run with
     Global            => (In_Out => (Memory, Net.World, Net.Is_Open, Net.Reached_For), Output => Net.Time_Is_Fresh),
     Pre               => Is_Ready,
     Always_Terminates => False,
     No_Return;

end Gate.Service;
