with Interfaces; use Interfaces;

--  Internet addresses, and which of them are local.
package Gate.Addresses with SPARK_Mode, Pure is

   --  An IPv6 address. The IPv4 address a.b.c.d is ::ffff:a.b.c.d.
   type Address is array (0 .. 15) of Unsigned_8;

   function Is_Zero (A : Address; From, To : Integer) return Boolean is
     (for all I in From .. To => A (I) = 0)
   with Pre => From >= 0 and then To <= 15;

   function Is_IPv4 (A : Address) return Boolean is
     (Is_Zero (A, 0, 9) and then A (10) = 16#FF# and then A (11) = 16#FF#);

   function Is_Local_IPv4 (B1, B2, B3 : Unsigned_8) return Boolean is
     (B1 = 0                                              --  0.0.0.0/8       "this network"
      or else B1 = 10                                     --  10.0.0.0/8      private
      or else (B1 = 100 and then B2 in 64 .. 127)         --  100.64.0.0/10   carrier-grade NAT, tailnets
      or else B1 = 127                                    --  127.0.0.0/8     this computer
      or else (B1 = 169 and then B2 = 254)                --  169.254.0.0/16  link-local, cloud metadata
      or else (B1 = 172 and then B2 in 16 .. 31)          --  172.16.0.0/12   private, Docker
      or else (B1 = 192 and then B2 = 0 and then B3 = 0)  --  192.0.0.0/24    protocol assignments
      or else (B1 = 192 and then B2 = 168)                --  192.168.0.0/16  private
      or else (B1 = 198 and then B2 in 18 .. 19)          --  198.18.0.0/15   benchmarking
      or else B1 >= 224);                                 --  224.0.0.0/3     multicast, reserved, broadcast

   --  Some IPv6 addresses carry an IPv4 address that a translator sends the traffic on to. That one counts.
   --  Old ranges that are not on this list, such as fec0::/10, are public on purpose: they need a permission, but no
   --  rule that says "private".
   function Is_Local (A : Address) return Boolean is
     (if Is_IPv4 (A)
        or else Is_Zero (A, 0, 11)                        --  ::/96           IPv4-compatible, also :: and ::1
        or else (A (0) = 0 and then A (1) = 16#64# and then A (2) = 16#FF# and then A (3) = 16#9B#
                 and then Is_Zero (A, 4, 11))             --  64:ff9b::/96    NAT64
      then Is_Local_IPv4 (A (12), A (13), A (14))
      elsif A (0) = 16#20# and then A (1) = 16#02#        --  2002::/16       6to4
      then Is_Local_IPv4 (A (2), A (3), A (4))
      else A (0) in 16#FC# .. 16#FD#                      --  fc00::/7        private
        or else (A (0) = 16#FE# and then A (1) in 16#80# .. 16#BF#)   --  fe80::/10  link-local
        or else A (0) = 16#FF#                            --  ff00::/8        multicast
        or else (A (0) = 0 and then A (1) = 16#64# and then A (2) = 16#FF# and then A (3) = 16#9B#
                 and then A (4) = 0 and then A (5) = 1)); --  64:ff9b:1::/48  local NAT64

end Gate.Addresses;
