// Command mde-sandbox-proxy is the parts of an MDE sandbox around the gate. The first argument says which:
//
//	web        the web helper: the HTTP proxy the agent uses, connected through the gate
//	model      the model helper: forwards inference requests and adds the person's key, connected through the gate
//	configure  hands the model helper its endpoints and keys, from standard input
//	link       joins MDE's pipe to the gate's control socket
//	chat       joins MDE's pipe to the agent's OpenCode server
//
// The agent, the web helper and the model helper share one network with nothing in it but themselves. The gate, which
// alone has a real one and decides what is opened, is a program of its own (sandbox/gate) and reached only through
// socket files; see docs/architecture.md, "Sandboxes".
package main

import (
	"fmt"
	"log"
	"os"
	"os/signal"
	"syscall"
)

func main() {
	log.SetFlags(0)
	// The first process of a container is not ended by a signal it does not handle.
	stop := make(chan os.Signal, 1)
	signal.Notify(stop, syscall.SIGTERM, syscall.SIGINT)
	go func() { <-stop; os.Exit(0) }()
	if err := run(os.Args[1:]); err != nil {
		log.Fatal(err)
	}
}

func run(args []string) error {
	if len(args) != 1 {
		return fmt.Errorf("usage: mde-sandbox-proxy web|model|configure|link|chat")
	}
	switch args[0] {
	case "web":
		return runWeb()
	case "model":
		return runModel()
	case "configure":
		return runConfigure(os.Stdin)
	case "link":
		return runLink()
	case "chat":
		return runChat()
	}
	return fmt.Errorf("unknown part %q", args[0])
}
