package ci

import (
	"errors"
	"os"

	"github.com/magefile/mage/mg"
	"github.com/magefile/mage/sh"
	"github.com/rs/zerolog/log"
)

func installGhrIfNeeded() error {
	err := sh.Run("command", "-v", "ghr")
	if err == nil {
		return nil
	}
	log.Info().Msg("ghr not found, will install")
	// Ideally, I'd just use a library, but all of them seem to live in the main package, so no import :(
	return sh.RunV("go", "install", "github.com/tcnksm/ghr@v0.13.0")
}

// Release releases the artifacts
func Release() error {
	mg.Deps(installGhrIfNeeded)

	tag := os.Getenv("BUILD_TAG")
	if tag == "" {
		return errors.New("no tag specified")
	}
	token := os.Getenv("GITHUB_TOKEN")
	if token == "" {
		return errors.New("no github token specified")
	}

	log.Info().Msgf("releasing for TAG: %v", tag)

	err := sh.RunV("docker", "build", "-t", imageName, ".")
	if err != nil {
		log.Error().Err(err).Msgf("could not build image")
		return err
	}

	containerID, err := sh.Output("docker", "create", imageName)
	if err != nil {
		log.Error().Err(err).Msgf("could not create container")
		return err
	}
	defer sh.Run("docker", "rm", containerID)

	// Old files should not get into release
	err = sh.Rm("./build/contracts")
	if err != nil {
		log.Error().Err(err).Msgf("could not remove old build artifacts")
		return err
	}
	_ = os.Mkdir("./build", 0700)
	err = sh.RunV("docker", "cp", containerID+":/src/build/contracts", "./build/contracts")
	if err != nil {
		log.Error().Err(err).Msgf("could not copy build artifacts")
		return err
	}

	return sh.RunV("ghr", "-replace", "-t", token, tag, "./build/contracts/")
}
