package paths

import (
	"os"
	"path/filepath"
)

type Roots struct {
	Config string `json:"config"`
	State  string `json:"state"`
	Cache  string `json:"cache"`
}

func Resolve() (Roots, error) {
	home, err := os.UserHomeDir()
	if err != nil {
		return Roots{}, err
	}
	resolve := func(env, fallback string) string {
		if value := os.Getenv(env); filepath.IsAbs(value) {
			return filepath.Join(value, "ramblings")
		}
		return filepath.Join(home, fallback, "ramblings")
	}
	return Roots{
		Config: resolve("XDG_CONFIG_HOME", ".config"),
		State:  resolve("XDG_STATE_HOME", ".local/state"),
		Cache:  resolve("XDG_CACHE_HOME", ".cache"),
	}, nil
}
