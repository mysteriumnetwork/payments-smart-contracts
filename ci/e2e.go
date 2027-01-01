package ci

import (
	"github.com/magefile/mage/sh"
	"github.com/rs/zerolog/log"
)

const imageName = "payments-smart-contracts"

// E2e runs the e2e test suite.
func E2e() error {
	err := sh.RunV("docker", "build", "-t", imageName, ".")
	if err != nil {
		log.Info().Msg("Could not build image")
		return err
	}
	err = sh.RunV("docker", "run", "--rm", imageName, "npm", "test")
	if err != nil {
		log.Info().Msg("Tests failed.")
		return err
	}
	log.Info().Msg("Tests succeeded!")
	return nil
}
