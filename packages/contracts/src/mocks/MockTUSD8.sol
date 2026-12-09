// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";

/// @notice LOCAL TESTING ONLY. On Aevum testnet use the real tUSD8 address instead.
contract MockTUSD8 is ERC20 {
    uint8 private immutable _dec;

    constructor(uint8 dec) ERC20("Mock tUSD8", "tUSD8") {
        _dec = dec;
    }

    function decimals() public view override returns (uint8) {
        return _dec;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}
