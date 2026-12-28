on run argv
  set sourceFile to POSIX file (item 1 of argv)
  set destFile to POSIX file (item 2 of argv)
  set outputKind to item 3 of argv
  with timeout of 420 seconds
    tell application "Keynote Creator Studio"
      set tempDoc to open sourceFile
      try
        if outputKind is "animation" then
          export tempDoc to destFile as QuickTime movie
        else
          export tempDoc to destFile as PDF
        end if
      on error messageText number errorNumber
        close tempDoc saving no
        error messageText number errorNumber
      end try
      close tempDoc saving no
    end tell
  end timeout
end run
